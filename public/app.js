/* TAKI ONE · giao diện vỏ theo design/concepts. Định tuyến hash:
   #/  #/apps  #/approvals  #/app/<id>?p=/duong-dan  #/connections  #/design
   Mọi con số lấy từ /api/one/* (số thật của 10 hệ thống). Không có dữ liệu thì nói không có. */
import { icon, MODULE_ICON, MODULE_TILE } from "/icons.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const state = { me: null, modules: [], summaries: null, summaryAt: 0, approvals: null, approvalsAt: 0, history: null, sso: {}, appPath: {}, accounts: {}, lastSub: {}, apSel: null, apFilter: null };

async function api(path, opts = {}) {
  const res = await fetch(path, { credentials: "same-origin", headers: { "content-type": "application/json" }, ...opts });
  const body = await res.json().catch(() => null);
  if (res.status === 401 && path !== "/api/one/login") { showLogin(); throw new Error("AUTH"); }
  if (!res.ok) throw Object.assign(new Error(body?.message ?? body?.error ?? `HTTP ${res.status}`), { status: res.status, body });
  return body;
}
function toast(msg) { const t = $("#toast"); t.textContent = msg; clearTimeout(toast.t); toast.t = setTimeout(() => (t.textContent = ""), 4200); }

/* ---------- Định dạng kiểu Việt Nam ---------- */
const nf = new Intl.NumberFormat("vi-VN");
function money(v) {
  const a = Math.abs(v);
  if (a >= 1e9) return `${nf.format(Math.round(v / 1e7) / 100)} tỷ`;
  if (a >= 1e6) return `${nf.format(Math.round(v / 1e5) / 10)} triệu`;
  return `${nf.format(v)} đ`;
}
const fmt = (m) => (m.unit === "percent" ? `${nf.format(Math.round(m.value * 10) / 10)}%` : m.unit === "VND" ? money(m.value) : nf.format(m.value));
const fullVnd = (v) => `${nf.format(v)} đ`;
const ago = (iso) => {
  if (!iso) return "không rõ";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 0 || s > 86400 * 365) return new Date(iso).toLocaleString("vi-VN");
  return s < 60 ? "vừa xong" : s < 3600 ? `${Math.round(s / 60)} phút trước` : s < 86400 ? `${Math.round(s / 3600)} giờ trước` : `${Math.round(s / 86400)} ngày trước`;
};
const ddmm = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const monthLabel = () => { const d = new Date(); return `Tháng ${d.getMonth() + 1}, ${d.getFullYear()}`; };
const tile = (cls, ic, sm) => `<div class="tile ${cls}${sm ? " sm" : ""}">${icon(ic, sm ? 22 : 30, 2)}</div>`;
const modOf = (id) => state.modules.find((m) => m.id === id);
const modTile = (id, sm = true) => tile(MODULE_TILE[id] ?? "blue", MODULE_ICON[modOf(id)?.icon] ?? "grid", sm);

/* ---------- Đăng nhập ---------- */
/* Đăng nhập một chạm (chỉ hiện khi mở TAKI ONE ngay trên máy chạy nó) */
async function loadDemoAccounts() {
  try {
    const r = await fetch("/api/one/demo-accounts").then((x) => x.json());
    const box = $("#demo-box");
    if (!r.data?.enabled || !r.data.accounts.length) { box.hidden = true; return; }
    const ROLE = { owner: "CEO · Quản trị", admin: "Quản trị", member: "Thành viên" };
    $("#demo-list").innerHTML = r.data.accounts.map((a) => `<button type="button" class="demo-acc" data-email="${esc(a.email)}"><span class="avatar">${esc((a.name || a.email).trim()[0].toUpperCase())}</span><span class="t"><b>${esc(a.name || a.email)}</b><small>${esc(a.email)} · ${esc(ROLE[a.role] ?? a.role)}</small></span><span class="go">Vào ngay →</span></button>`).join("");
    box.hidden = false;
    $("#demo-list").querySelectorAll(".demo-acc").forEach((b) => (b.onclick = async () => {
      const label = b.querySelector(".go");
      b.disabled = true; label.textContent = "Đang vào 10 hệ thống…"; $("#login-error").textContent = "";
      try {
        const res = await api("/api/one/demo-login", { method: "POST", body: JSON.stringify({ email: b.dataset.email }) });
        state.sso = Object.fromEntries(res.data.sso.map((x) => [x.id, x]));
        await boot();
        toast(`Đã đăng nhập một lần vào ${res.data.sso.filter((x) => x.ok).length}/${res.data.sso.length} hệ thống`);
      } catch (err) { if (err.message !== "AUTH") $("#login-error").textContent = err.body?.message ?? err.message; }
      finally { b.disabled = false; label.textContent = "Vào ngay →"; }
    }));
  } catch { $("#demo-box").hidden = true; }
}
function showLogin() { loadDemoAccounts(); $("#shell").hidden = true; $("#login").hidden = false; for (const id of ["#fab-ai", "#fab-fb", "#ai-panel"]) $(id).hidden = true; }
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const btn = e.target.querySelector("button");
  btn.disabled = true; btn.textContent = "Đang đăng nhập vào 10 hệ thống…"; $("#login-error").textContent = "";
  try {
    const r = await api("/api/one/login", { method: "POST", body: JSON.stringify({ email: f.get("email"), password: f.get("password"), code: f.get("code") || undefined }) });
    state.sso = Object.fromEntries(r.data.sso.map((s) => [s.id, s]));
    await boot();
    toast(`Đã đăng nhập một lần vào ${r.data.sso.filter((s) => s.ok).length}/${r.data.sso.length} hệ thống`);
  } catch (err) {
    if (err.body?.error === "TOTP_REQUIRED" || err.body?.error === "TOTP_INVALID") { $("#code-row").hidden = false; $("#code-row input").focus(); }
    if (err.message !== "AUTH") $("#login-error").textContent = err.body?.message ?? err.message;
  } finally { btn.disabled = false; btn.textContent = "Đăng nhập"; }
});
$("#logout").addEventListener("click", async () => {
  await api("/api/one/logout", { method: "POST", body: "{}" }).catch(() => null);
  Object.assign(state, { summaries: null, approvals: null, history: null, sso: {}, appPath: {} });
  showLogin();
});

/* ---------- Dữ liệu ---------- */
async function loadSummaries(force = false) {
  if (state.summaries && !force && Date.now() - state.summaryAt < 15000) return state.summaries;
  const r = await api("/api/one/summary");
  state.summaries = r.data; state.summaryAt = Date.now();
  const n = r.data.filter((s) => s.status === "connected").length;
  const b = $("#live-badge");
  b.className = `live ${n === r.data.length ? "ok" : n ? "warn" : "bad"}`;
  b.innerHTML = `${icon("database", 18)}<span class="lt">Dữ liệu thật · </span>${n}/${r.data.length} nguồn`;
  renderNav();
  return r.data;
}
async function loadApprovals(force = false) {
  if (state.approvals && !force && Date.now() - state.approvalsAt < 15000) return state.approvals;
  const r = await api("/api/one/approvals");
  state.approvals = r.data; state.approvalsAt = Date.now();
  $("#bell").innerHTML = icon("bell", 24) + (r.data.total ? `<span class="pip"></span>` : "");
  renderNav();
  return r.data;
}
async function loadHistory() { state.history = (await api("/api/one/history")).data; return state.history; }
const summaryOf = (id) => state.summaries?.find((x) => x.id === id);
function metric(id, key) {
  const s = summaryOf(id);
  return s?.status === "connected" ? s.metrics.find((m) => m.key === key) ?? null : null;
}
/** So sánh với ảnh chụp cũ nhất trong khoảng 30 ngày gần đây (lịch sử do TAKI ONE tự lưu mỗi ngày). */
function compare(id, key, value) {
  const days = Object.keys(state.history ?? {}).sort();
  const today = days.at(-1);
  const older = days.filter((d) => d < today && state.history[d]?.[id]?.[key] !== undefined);
  if (!older.length) return { text: days.length ? `Đang tích lũy lịch sử từ ${ddmm(days[0])}` : "Đang tích lũy lịch sử" };
  const target = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const base = older.find((d) => d >= target) ?? older.at(-1);
  const prev = state.history[base][id][key];
  if (!prev) return { text: `So với ${ddmm(base)}: ${prev === value ? "không đổi" : "trước đó bằng 0"}` };
  const pct = ((value - prev) / Math.abs(prev)) * 100;
  return { pct, text: `so với ${ddmm(base)}` };
}

/* ---------- Khung: menu, thanh trên ---------- */
function currentApp() { const m = (location.hash.slice(1) || "/").match(/^\/app\/([a-z]+)/); return m ? m[1] : null; }
function moduleStatus(id) {
  const s = summaryOf(id);
  return !s ? "" : s.status === "connected" ? "ok" : s.status === "offline" ? "err" : "wait";
}
function activeSubPath(id) {
  const cur = (state.appPath[id] ?? "").split("?")[0];
  let best = null;
  for (const g of summaryOf(id)?.nav ?? [])
    for (const i of g.items) {
      const p = i.path.split("?")[0];
      if ((cur === p || cur.startsWith(p.endsWith("/") ? p : p + "/")) && (!best || p.length > best.length)) best = p;
    }
  if (best) state.lastSub[id] = best;
  return best ?? state.lastSub[id] ?? null;
}
function renderNav() {
  const route = (location.hash.slice(1) || "/").split("?")[0];
  const appId = currentApp();
  const link = (href, ic, label, extra = "", active = route === href) => `<a href="#${href}" class="${active ? "active" : ""}">${icon(ic, 22)}<span>${esc(label)}</span>${extra}</a>`;
  const subNav = (m) => {
    const nav = summaryOf(m.id)?.nav ?? [];
    if (!nav.length) return "";
    const act = activeSubPath(m.id);
    return `<div class="subnav">${nav.map((g) => (g.group ? `<h5>${esc(g.group)}</h5>` : "") + g.items.map((i) => `<a href="#/app/${m.id}?p=${encodeURIComponent(i.path)}" class="${i.path.split("?")[0] === act ? "active" : ""}">${esc(i.label)}</a>`).join("")).join("")}</div>`;
  };
  const apTotal = state.approvals?.total ?? 0;
  $("#nav").innerHTML =
    link("/", "home", "Tổng quan") + link("/apps", "grid", "Ứng dụng") +
    link("/approvals", "check", "Phê duyệt", apTotal ? `<span class="badge-n">${apTotal > 99 ? "99+" : apTotal}</span>` : "") +
    link("/connections", "share", "Trung tâm kết nối") +
    link("/finance", "wallet", "Doanh thu & Dòng tiền") +
    `<a href="#/app/video?p=${encodeURIComponent("/runs")}" class="${appId === "video" && (state.appPath.video ?? "").startsWith("/runs") ? "active" : ""}">${icon("sparkles", 22)}<span>Nhật ký Agent</span></a>` +
    link("/access", "shield", "Phân quyền") +
    (state.me?.canManage ? link("/users", "users", "Người dùng") + link("/events", "share", "Liên thông 10 hệ") + link("/notify", "bell", "Bản tin & cảnh báo") : "") +
    link("/brain", "book", "Nạp DNA & sản phẩm") +
    link("/improve", "refresh", "Vòng cải tiến") +
    `<h4>Không gian làm việc</h4>` +
    state.modules.map((m) => {
      const st = moduleStatus(m.id);
      return link(`/app/${m.id}`, MODULE_ICON[m.icon] ?? "grid", m.short, st ? `<i class="dot ${st}"></i>` : "", appId === m.id) + (appId === m.id ? subNav(m) : "");
    }).join("") +
    `<h4>Hệ thống</h4>` + link("/design", "compass", "Thiết kế 60 màn");
  $("#nav .subnav a.active")?.scrollIntoView({ block: "nearest" });
}
const closeMenu = () => { $("#sidebar").classList.remove("open"); $("#scrim").classList.remove("open"); };
$("#menu").addEventListener("click", () => { $("#sidebar").classList.toggle("open"); $("#scrim").classList.toggle("open"); });
$("#scrim").addEventListener("click", closeMenu);
$("#nav").addEventListener("click", (e) => { if (e.target.closest("a")) closeMenu(); });
$("#bell").addEventListener("click", () => (location.hash = "/approvals"));
/* Giao diện sáng (ảnh OVERVIEW_02) hoặc tối (OVERVIEW_01); nhớ theo trình duyệt, lỗi bộ nhớ thì dùng mặc định. */
function applyTheme(t) { document.body.classList.toggle("theme-light", t === "light"); $("#theme").textContent = t === "light" ? "Giao diện tối" : "Giao diện sáng"; }
let theme = "dark";
try { theme = localStorage.getItem("taki-one-theme") === "light" ? "light" : "dark"; } catch {}
applyTheme(theme);
$("#theme").addEventListener("click", () => { theme = theme === "light" ? "dark" : "light"; applyTheme(theme); try { localStorage.setItem("taki-one-theme", theme); } catch {} });

/* ---------- Biểu đồ đường (SVG) ---------- */
function lineChart(points, series) {
  const W = 760, H = 250, L = 56, R = 56, T = 16, B = 34;
  const n = points.length, x = (i) => L + (n === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1));
  const axes = series.map((s) => {
    const vals = points.map((p) => p[s.key]).filter((v) => Number.isFinite(v));
    const max = Math.max(...vals, 1), min = Math.min(...vals, 0);
    const lo = min > 0 ? min * 0.8 : 0, hi = max * 1.1;
    return { ...s, y: (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo || 1)), ticks: [0, 1, 2, 3, 4].map((k) => lo + ((hi - lo) * k) / 4) };
  });
  const grid = [0, 1, 2, 3, 4].map((k) => { const y = T + ((H - T - B) * k) / 4; return `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="#e7eef8"/>`; }).join("");
  const labels = axes.map((a, ai) => a.ticks.map((t) => `<text x="${ai ? W - R + 8 : L - 8}" y="${a.y(t) + 4}" font-size="11" fill="#6b7b92" text-anchor="${ai ? "start" : "end"}">${esc(a.fmt(t))}</text>`).join("")).join("");
  const xl = points.map((p, i) => (n <= 8 || i % Math.ceil(n / 8) === 0 || i === n - 1 ? `<text x="${x(i)}" y="${H - 10}" font-size="11.5" fill="#55667f" text-anchor="middle">${esc(p.label)}</text>` : "")).join("");
  const lines = axes.map((a) => {
    const pts = points.map((p, i) => (Number.isFinite(p[a.key]) ? [x(i), a.y(p[a.key])] : null)).filter(Boolean);
    if (!pts.length) return "";
    const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
    const area = pts.length > 1 ? `<path d="${d}L${pts.at(-1)[0]},${H - B}L${pts[0][0]},${H - B}Z" fill="url(#g-${a.key})"/>` : "";
    return `<defs><linearGradient id="g-${a.key}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a.color}" stop-opacity=".28"/><stop offset="1" stop-color="${a.color}" stop-opacity="0"/></linearGradient></defs>${area}<path d="${d}" fill="none" stroke="${a.color}" stroke-width="3" stroke-linejoin="round"/>` + pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="${i === pts.length - 1 ? 6 : 4.5}" fill="${i === pts.length - 1 ? "#fff" : a.color}" stroke="${a.color}" stroke-width="2.5"/>`).join("");
  }).join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Biểu đồ tăng trưởng">${grid}${labels}${xl}${lines}</svg>`;
}

/* ---------- A01 · Tổng quan CEO ---------- */
const KPI = [
  { id: "orders", key: "net_collected_vnd", label: "Doanh thu đã thu", ic: "database", cls: "blue" },
  { id: "crm", key: "customers", label: "Khách hàng", ic: "person", cls: "green" },
  { id: "workspace", key: "task_completion_rate", label: "Hiệu suất công việc", ic: "chart", cls: "purple" },
  { id: "ads", key: "spend_30d", label: "Chi phí Marketing", ic: "megaphone", cls: "cyan" }
];
function kpiCard(k) {
  const m = metric(k.id, k.key), s = summaryOf(k.id);
  if (!m) return `<div class="kpi empty" style="--tile:var(--t-${k.cls})">${tile(k.cls, k.ic)}<div class="kpi-body"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value">Chưa có dữ liệu</div><div class="kpi-sub">${esc(s?.error ?? `Nguồn ${modOf(k.id)?.short} chưa kết nối`)}</div></div></div>`;
  const c = compare(k.id, k.key, m.value);
  const good = k.key === "spend_30d" ? c.pct < 0 : c.pct > 0;
  const delta = Number.isFinite(c.pct) ? `<span class="${good ? "up" : "down"}">${icon(c.pct >= 0 ? "arrowUp" : "arrowDown", 14, 2.6)}${c.pct >= 0 ? "+" : ""}${nf.format(Math.round(c.pct * 10) / 10)}%</span>` : "";
  if (k.key === "spend_30d") c.text = `30 ngày · ${c.text}`;
  return `<div class="kpi ${k.cls}" title="${esc(m.label)} · nguồn ${esc(modOf(k.id)?.name)}">${tile(k.cls, k.ic)}<div class="kpi-body"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value num">${esc(fmt(m))}</div><div class="kpi-sub">${delta}${esc(c.text)}</div></div></div>`;
}
function insights() {
  const out = [], ap = state.approvals;
  if (ap?.total) out.push({ ic: "check", t: `${nf.format(ap.total)} yêu cầu chờ bạn duyệt`, s: ap.overdue ? `${ap.overdue} yêu cầu đã quá hạn, nên xử lý trước` : `Từ ${ap.modules.filter((x) => x.total).length} hệ thống` });
  const od = metric("orders", "overdue_vnd"), rc = metric("orders", "receivable_vnd");
  if (od?.value) out.push({ ic: "alert", t: `Công nợ quá hạn ${money(od.value)}`, s: rc ? `Trên tổng phải thu ${money(rc.value)}` : "Theo hệ thống Đơn hàng" });
  const ot = metric("workspace", "overdue_tasks"), bt = metric("workspace", "blocked_tasks");
  if (ot?.value) out.push({ ic: "clock", t: `${nf.format(ot.value)} công việc quá hạn`, s: bt?.value ? `${nf.format(bt.value)} việc đang bị chặn` : "Theo Workspace" });
  const al = metric("ads", "open_alerts"), roas = metric("ads", "roas_internal_30d");
  if (al?.value) out.push({ ic: "megaphone", t: `${nf.format(al.value)} cảnh báo quảng cáo mở`, s: roas ? `ROAS nội bộ 30 ngày ${nf.format(Math.round(roas.value) / 100)} lần` : "Theo Ads AI" });
  const wr = metric("crm", "win_rate"), pv = metric("crm", "pipeline_value");
  if (wr) out.push({ ic: "trend", t: `Tỷ lệ thắng ${nf.format(wr.value)}%`, s: pv ? `Pipeline đang mở ${money(pv.value)}` : "Theo CRM" });
  return out.slice(0, 3);
}
function approvalRows(items, limit) {
  if (!items.length) return `<div class="empty-box">Không có yêu cầu nào đang chờ trong 10 hệ thống.</div>`;
  return items.slice(0, limit).map((i) => `<div class="aprow">${modTile(i.moduleId)}<div class="txt"><strong title="${esc(i.title)}">${esc(i.title)}</strong><small>${esc(modOf(i.moduleId)?.short)}${i.kind ? ` · ${esc(i.kind)}` : ""}${i.amountVnd ? ` · ${esc(fullVnd(i.amountVnd))}` : ""}${i.status === "overdue" ? " · quá hạn" : ""}</small></div><button class="btn" data-go="/app/${i.moduleId}?p=${encodeURIComponent(i.path)}">Xem xét</button></div>`).join("");
}
function appCards(big) {
  return state.modules.map((m) => {
    const s = summaryOf(m.id);
    const st = s?.status === "connected" ? `<span class="tag ok">Đã kết nối</span>` : s?.status === "offline" ? `<span class="tag bad">Ngoại tuyến</span>` : `<span class="tag warn">Chờ kết nối</span>`;
    const extra = big
      ? `<div class="minimetrics">${(s?.metrics ?? []).slice(0, 4).map((x) => `<div><b class="num">${esc(fmt(x))}</b><span>${esc(x.label)}</span></div>`).join("") || `<div style="grid-column:1/-1"><span>${esc(s?.error ?? "Chưa có số liệu")}</span></div>`}</div>
         <div class="quicklinks">${(s?.links ?? []).slice(0, 4).map((l) => `<a href="#/app/${m.id}?p=${encodeURIComponent(l.path)}">${esc(l.label)}</a>`).join("")}</div>`
      : "";
    return `<article class="appcard"><header>${modTile(m.id)}<div class="t"><div class="trow"><h3>${esc(big ? m.name : m.short)}</h3>${st}</div><p>${esc(m.desc)}</p></div></header>${extra}<button class="open" data-go="/app/${m.id}">Mở ứng dụng ${icon("arrowRight", 16)}</button></article>`;
  }).join("");
}
function dataStrip() {
  const S = state.summaries ?? [], ok = S.filter((s) => s.status === "connected");
  // Đồng hồ demo của vài app neo ngày giả, nên độ tươi tính theo lúc TAKI ONE đọc số
  const newest = state.summaryAt ? new Date(state.summaryAt).toISOString() : null;
  const days = Object.keys(state.history ?? {}).length;
  return `<div class="datastrip">
    <div><span class="ic">${icon("database", 28)}</span><strong style="font-size:18px">Tình trạng dữ liệu</strong></div>
    <div><span class="ic ok">${icon("check", 26)}</span><div><strong>${ok.length}/9 nguồn đã kết nối</strong><span>${esc(ok.map((s) => modOf(s.id)?.short).join(", "))}</span></div></div>
    <div><span class="ic">${icon("clock", 26)}</span><div><strong>Độ tươi dữ liệu</strong><span>Đọc trực tiếp ${esc(ago(newest))}</span></div></div>
    <div><span class="ic">${icon("refresh", 26)}</span><div><strong>Chu kỳ đồng bộ</strong><span>Đọc trực tiếp, bộ đệm 15 giây</span></div></div>
    <div><span class="ic">${icon("calendar", 26)}</span><div><strong>Lịch sử số liệu</strong><span>${days} ngày đã lưu</span></div></div>
    <div style="margin-left:auto"><button class="btn soft" data-go="/connections">${icon("database", 18)} Chi tiết nguồn &amp; lịch sử</button></div>
  </div>`;
}
function bindGo(root) { root.querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => (location.hash = b.dataset.go))); }

async function viewOverview(el) {
  const first = (state.me?.name ?? "").toUpperCase();
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Toàn cảnh doanh nghiệp</h1><p>Một điểm chạm. Toàn bộ TAKI.</p>
      <div class="hero-actions"><button class="pill white" data-go="/apps">${icon("grid", 22)} Mở ứng dụng</button><button class="pill" data-go="/connections">${icon("share", 22)} Trung tâm kết nối</button><span class="hero-tag"><b>${esc(first)}</b> · CEO WORKSPACE</span></div></div>
      <div class="datepill">${icon("calendar", 20)} ${esc(monthLabel())}</div></div>
    <div id="ov"><div class="kpis">${KPI.map(() => `<div class="kpi empty"><div class="kpi-body"><div class="kpi-value">Đang tải…</div></div></div>`).join("")}</div></div>`;
  bindGo(el);
  await Promise.all([loadSummaries(), loadApprovals().catch(() => null)]);
  await loadHistory().catch(() => null);
  const box = $("#ov");
  if (!box) return;
  const days = Object.keys(state.history ?? {}).sort().slice(-12);
  const pts = days.map((d) => ({ label: ddmm(d), rev: state.history[d]?.orders?.net_collected_vnd, cus: state.history[d]?.crm?.customers }));
  const chart = days.length >= 2
    ? lineChart(pts, [{ key: "rev", color: "#0755ec", fmt: (v) => money(v) }, { key: "cus", color: "#12b886", fmt: (v) => nf.format(Math.round(v)) }])
    : `<div class="chart-empty"><div>${icon("trend", 34)}<br/><b>Biểu đồ cần ít nhất 2 ngày số liệu.</b><br/>TAKI ONE tự lưu số liệu thật mỗi ngày${days[0] ? ` từ ${ddmm(days[0])}` : ""}; biểu đồ sẽ đầy dần, không dùng số minh hoạ.</div></div>`;
  const ins = insights();
  box.innerHTML = `<div class="kpis">${KPI.map(kpiCard).join("")}</div>
    <div class="row r-2-1">
      <section class="panel"><div class="panel-head"><div><h2>Tăng trưởng kinh doanh</h2><div class="sub">Doanh thu đã thu và số khách hàng theo ngày</div></div><div class="legend"><span><i style="background:#0755ec"></i>Doanh thu (đã thu ròng)</span><span><i style="background:#12b886"></i>Khách hàng</span></div></div><div class="panel-body">${chart}</div></section>
      <section class="intel"><div class="intel-head">${icon("sparkles", 34, 1.8)}<div><h2>TAKI Intelligence</h2><div class="sub">Gợi ý từ số liệu thật của 10 hệ thống</div></div></div>
        ${ins.map((x) => `<div class="insight"><div class="ib">${icon(x.ic, 22)}</div><div><strong>${esc(x.t)}</strong><span>${esc(x.s)}</span></div></div>`).join("") || `<div class="insight"><div><strong>Chưa có điểm cần chú ý</strong><span>Các chỉ số chính đang ổn</span></div></div>`}
        <button class="btn" data-go="/approvals">Mở Trung tâm phê duyệt</button><small>Quy tắc tự động trên số liệu, không phải dự báo AI</small></section>
    </div>
    <div class="row r-2-1">
      <section class="panel"><div class="panel-head"><div><h2>Hệ sinh thái ứng dụng</h2><div class="sub">Kết nối và vận hành toàn bộ doanh nghiệp trên TAKI ONE</div></div><a class="link-more" href="#/apps">Quản lý ứng dụng ${icon("arrowRight", 16)}</a></div><div class="panel-body"><div class="apps">${appCards(false)}</div></div></section>
      <section class="panel"><div class="panel-head"><div><h2>Cần bạn phê duyệt</h2><div class="sub">${state.approvals ? `${nf.format(state.approvals.total)} yêu cầu đang chờ trong 10 hệ thống` : "Chưa đọc được hàng chờ"}</div></div><a class="link-more" href="#/approvals">Xem tất cả ${icon("arrowRight", 16)}</a></div><div class="panel-body"><div class="approvals-list">${approvalRows(state.approvals?.items ?? [], 4)}</div></div></section>
    </div>
    ${dataStrip()}
    <div class="foot">Số liệu thật từ database của 10 hệ thống · tài khoản demo của từng hệ thống theo config/sso-map.json</div>`;
  bindGo(box);
}

/* ---------- B01 · Hệ sinh thái ---------- */
async function viewApps(el) {
  el.innerHTML = `<div class="hero"><div class="hero-main"><div class="crumb">TAKI ONE ${icon("arrowRight", 14)} Ứng dụng</div><h1>Hệ sinh thái ứng dụng</h1><p>10 hệ thống cốt lõi, một lần đăng nhập. Mỗi hệ thống giữ database, phân quyền và nghiệp vụ riêng.</p>
    <div class="hero-actions"><button class="pill white" data-go="/connections">${icon("share", 22)} Trung tâm kết nối</button><button class="pill" data-go="/approvals">${icon("check", 22)} Phê duyệt</button></div></div></div><div id="apps-box" style="margin-top:20px">Đang tải…</div>`;
  bindGo(el);
  await loadSummaries();
  $("#apps-box").innerHTML = `<div class="apps big">${appCards(true)}</div>`;
  bindGo($("#apps-box"));
}

/* ---------- B05 · Trung tâm phê duyệt ---------- */
async function viewApprovals(el) {
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Trung tâm phê duyệt</h1><p>Toàn bộ yêu cầu đang chờ duyệt trong 10 hệ thống. Duyệt hoặc từ chối trong hệ thống gốc để giữ đúng quyền, uỷ quyền và nhật ký kiểm toán.</p>
    <div class="hero-actions"><button class="pill white">${icon("check", 22)} Trung tâm phê duyệt</button><button class="pill" id="ap-refresh">${icon("refresh", 22)} Làm mới</button></div></div><div class="datepill">${icon("calendar", 20)} ${esc(monthLabel())}</div></div><div id="ap">Đang đọc hàng chờ của 10 hệ thống…</div>`;
  $("#ap-refresh").onclick = async () => { await loadApprovals(true); paintApprovals(); };
  await Promise.all([loadApprovals(), loadSummaries()]);
  paintApprovals();
}
function paintApprovals() {
  const box = $("#ap");
  if (!box) return;
  const A = state.approvals, items = A.items;
  const f = (state.apFilter ??= { status: new Set(["pending", "overdue"]), mods: new Set(state.modules.map((m) => m.id)) });
  const shown = items.filter((i) => f.status.has(i.status) && f.mods.has(i.moduleId));
  const sel = shown.find((i) => `${i.moduleId}:${i.id}` === state.apSel) ?? shown[0];
  const sum = items.reduce((n, i) => n + (i.amountVnd ?? 0), 0);
  const withReq = A.modules.filter((m) => m.total).length;
  const broken = A.modules.filter((m) => m.status !== "connected");
  const kpi = (cls, ic, label, val, sub) => `<div class="kpi ${cls}">${tile(cls, ic)}<div class="kpi-body"><div class="kpi-label">${label}</div><div class="kpi-value num">${val}</div><div class="kpi-sub">${sub}</div></div></div>`;
  const cnt = (pred) => items.filter(pred).length;
  box.innerHTML = `<div class="kpis">
      ${kpi("blue", "inbox", "Chờ phê duyệt", nf.format(A.total), `${nf.format(items.length)} yêu cầu đang hiện`)}
      ${kpi("red", "clock", "Quá hạn", nf.format(A.overdue), "Theo hạn xử lý của từng hệ thống")}
      ${kpi("green", "grid", "Hệ thống có yêu cầu", `${withReq}/${mods.length}`, `${mods.length - broken.length}/${mods.length} hệ thống trả được hàng chờ`)}
      ${kpi("purple", "wallet", "Giá trị chờ duyệt", esc(money(sum)), "Tổng số tiền của yêu cầu có số tiền")}
    </div>
    ${broken.length ? `<div class="notice amber" style="margin-bottom:16px">Chưa đọc được hàng chờ của: ${broken.map((m) => `<b>${esc(modOf(m.id)?.short)}</b> (${esc(m.error)})`).join(", ")}.</div>` : ""}
    <div class="row r-3">
      <section class="panel filters"><h3>Trạng thái</h3>
        ${[["pending", "Chờ phê duyệt"], ["overdue", "Quá hạn"]].map(([k, l]) => `<label><input type="checkbox" data-st="${k}" ${f.status.has(k) ? "checked" : ""}/> ${l}<span class="n">${cnt((i) => i.status === k)}</span></label>`).join("")}
        <h3>Hệ thống</h3>
        ${state.modules.map((m) => `<label><input type="checkbox" data-mod="${m.id}" ${f.mods.has(m.id) ? "checked" : ""}/> ${esc(m.short)}<span class="n">${A.modules.find((x) => x.id === m.id)?.total ?? 0}</span></label>`).join("")}
      </section>
      <section class="panel"><div class="panel-head"><div><h2>Danh sách yêu cầu (${shown.length})</h2><div class="sub">Quá hạn lên trước, mới nhất trước</div></div></div>
        <div class="table-scroll"><table><thead><tr><th>Yêu cầu</th><th>Hệ thống</th><th style="text-align:right">Số tiền</th><th>Trạng thái</th></tr></thead><tbody>
        ${shown.map((i) => `<tr data-sel="${esc(i.moduleId)}:${esc(i.id)}" class="${i === sel ? "sel" : ""}" style="cursor:pointer"><td><b>${esc(i.title)}</b><div class="sub">${[i.kind, i.requester, i.createdAt ? new Date(i.createdAt).toLocaleDateString("vi-VN") : null].filter(Boolean).map(esc).join(" · ")}</div></td><td><span class="modcell">${esc(modOf(i.moduleId)?.short)}</span></td><td class="r">${i.amountVnd ? esc(fullVnd(i.amountVnd)) : "—"}</td><td>${i.status === "overdue" ? `<span class="tag bad">Quá hạn</span>` : `<span class="tag warn">Chờ phê duyệt</span>`}</td></tr>`).join("") || `<tr><td colspan="4"><div class="empty-box">Không có yêu cầu nào theo bộ lọc này.</div></td></tr>`}
        </tbody></table></div></section>
      <section class="panel"><div class="panel-head"><div><h2>Chi tiết yêu cầu</h2></div></div>
        ${sel ? `<div class="detail"><div style="display:flex;gap:12px;align-items:center">${modTile(sel.moduleId)}<h3>${esc(sel.title)}</h3></div>
          <dl class="kv"><dt>Hệ thống</dt><dd>${esc(modOf(sel.moduleId)?.name)}</dd><dt>Loại</dt><dd>${esc(sel.kind ?? "—")}</dd><dt>Người tạo</dt><dd>${esc(sel.requester ?? "—")}</dd><dt>Ngày tạo</dt><dd>${sel.createdAt ? esc(new Date(sel.createdAt).toLocaleString("vi-VN")) : "—"}</dd><dt>Hạn xử lý</dt><dd>${sel.dueAt ? esc(new Date(sel.dueAt).toLocaleString("vi-VN")) : "Không đặt hạn"}</dd><dt>Ưu tiên</dt><dd>${{ high: `<span class="tag bad">Cao</span>`, medium: `<span class="tag warn">Trung bình</span>`, low: `<span class="tag info">Thấp</span>` }[sel.priority] ?? "—"}</dd></dl>
          ${sel.amountVnd ? `<div class="amount-box"><small>Số tiền đề xuất</small><b class="num">${esc(fullVnd(sel.amountVnd))}</b></div>` : ""}
          <button class="btn primary big" data-go="/app/${sel.moduleId}?p=${encodeURIComponent(sel.path)}">${icon("check", 20)} Mở trong ${esc(modOf(sel.moduleId)?.short)} để duyệt</button>
          <div class="notice">Duyệt, từ chối và uỷ quyền thực hiện trong ${esc(modOf(sel.moduleId)?.short)}, nơi kiểm quyền và ghi nhật ký kiểm toán. TAKI ONE không tự duyệt thay.</div></div>` : `<div class="detail"><div class="empty-box">Chọn một yêu cầu để xem chi tiết.</div></div>`}
      </section>
    </div>`;
  box.querySelectorAll("[data-st]").forEach((c) => (c.onchange = () => { c.checked ? f.status.add(c.dataset.st) : f.status.delete(c.dataset.st); paintApprovals(); }));
  box.querySelectorAll("[data-mod]").forEach((c) => (c.onchange = () => { c.checked ? f.mods.add(c.dataset.mod) : f.mods.delete(c.dataset.mod); paintApprovals(); }));
  box.querySelectorAll("[data-sel]").forEach((r) => (r.onclick = () => { state.apSel = r.dataset.sel; paintApprovals(); }));
  bindGo(box);
}

/* ---------- Ứng dụng nhúng (chế độ nhúng: app chỉ vẽ nội dung) ---------- */
function setContext(m) {
  const ctx = $("#ctx");
  if (!m) { ctx.innerHTML = ""; return; }
  const acc = state.accounts[m.id];
  ctx.innerHTML = `<span class="ctx-app">${modTile(m.id)}${esc(m.short)}</span>${acc ? `<span class="ctx-acc" title="Tài khoản đang dùng trong ${esc(m.short)}">${esc(acc)}</span>` : ""}
    <button class="iconbtn" id="resso" title="Đăng nhập lại ${esc(m.short)}">${icon("refresh", 20)}</button><button class="iconbtn" id="newtab" title="Mở ${esc(m.short)} ở tab riêng">${icon("external", 20)}</button>`;
  ctx.querySelector(".tile").style.cssText = "width:34px;height:34px;border-radius:10px";
  $("#newtab").onclick = () => window.open(`${m.webUrl}${state.appPath[m.id] ?? "/"}`, "_blank", "noopener");
  $("#resso").onclick = async () => {
    try { await api(`/api/one/sso/${m.id}`, { method: "POST", body: "{}" }); const f = $("#frame"); if (f) f.src = f.src; toast(`Đã đăng nhập lại ${m.short}`); }
    catch (e) { toast(`Không đăng nhập được ${m.short}: ${e.body?.data?.error ?? e.message}`); }
  };
}
async function viewApp(el, id, sub) {
  const m = modOf(id);
  if (!m) { el.innerHTML = `<div class="notice amber">Không có ứng dụng "${esc(id)}".</div>`; return; }
  await loadSummaries().catch(() => null);
  const s = summaryOf(id);
  const first = s?.nav?.[0]?.items?.[0]?.path ?? s?.links?.[0]?.path ?? "/";
  const path = sub && sub.startsWith("/") && !sub.startsWith("//") ? sub : state.appPath[id] ?? first;
  const src = `${m.webUrl}${path}`;
  el.classList.add("full");
  setContext(m);
  const existing = $("#frame");
  if (existing && existing.dataset.app === id) {
    if (state.appPath[id] !== path) { state.appPath[id] = path; existing.src = src; }
    renderNav();
    return;
  }
  state.appPath[id] = path;
  el.innerHTML = `<div class="frame-wrap"><div class="state" id="fstate">Đang mở ${esc(m.short)}…</div><iframe id="frame" data-app="${esc(id)}" title="${esc(m.name)}" src="${esc(src)}"></iframe></div>`;
  renderNav();
  $("#frame").addEventListener("load", () => $("#fstate")?.remove());
  setTimeout(() => {
    const st = $("#fstate");
    if (st) st.innerHTML = `Ứng dụng chưa phản hồi ở <code>${esc(m.webUrl)}</code>.<br/>Kiểm tra <a href="#/connections">Trung tâm kết nối</a> hoặc chạy <code>npm run up</code>.`;
  }, 15000);
}
window.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || d.type !== "taki-one:route" || typeof d.path !== "string" || !d.path.startsWith("/")) return;
  const m = modOf(d.app);
  if (!m || new URL(m.webUrl).origin !== e.origin) return;
  if (/^\/login(?:[/?#]|$)/.test(d.path)) { autoResso(m); return; }
  state.appPath[m.id] = d.path.slice(0, 500);
  if (currentApp() === m.id) {
    history.replaceState(null, "", `#/app/${m.id}?p=${encodeURIComponent(state.appPath[m.id])}`);
    document.title = `${typeof d.title === "string" && d.title ? d.title.slice(0, 80) : m.short} · TAKI ONE`;
    renderNav();
  }
});

/** Phiên của hệ con hết hạn (khung nhúng rơi về /login): cấp lại phiên một lần mỗi 30 giây mỗi hệ, rồi mở lại trang trước đó. */
const resso = {};
async function autoResso(m) {
  const now = Date.now();
  if (resso[m.id] && now - resso[m.id] < 30000) return;
  resso[m.id] = now;
  try {
    const r = await api(`/api/one/sso/${m.id}`, { method: "POST", body: "{}" });
    if (r?.data && r.data.ok === false) throw new Error(r.data.error ?? "SSO_FAILED");
    const f = $("#frame");
    if (f && currentApp() === m.id) f.src = `${m.webUrl}${state.appPath[m.id] ?? "/"}`;
    toast(`Phiên ${m.short} đã hết hạn, TAKI ONE vừa đăng nhập lại`);
  } catch (e) { toast(`Không tự đăng nhập lại được ${m.short}: ${e.body?.data?.error ?? e.message}`); }
}

/* ---------- L01 · Trung tâm kết nối ---------- */
async function viewConnections(el) {
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Trung tâm kết nối</h1><p>Kiểm tra trực tiếp cổng web, cổng API, đăng nhập một lần, hợp đồng số liệu và hàng chờ phê duyệt của từng hệ thống.</p>
    <div class="hero-actions"><button class="pill white" id="recheck">${icon("refresh", 22)} Kiểm tra lại</button><button class="pill" data-go="/apps">${icon("grid", 22)} Hệ sinh thái</button></div></div></div><div id="conn" style="margin-top:20px">Đang kiểm tra…</div>`;
  $("#recheck").onclick = () => viewConnections(el);
  bindGo(el);
  const [st, sum, me, ap] = await Promise.all([api("/api/one/status"), loadSummaries(true), api("/api/one/me"), loadApprovals(true).catch(() => null)]);
  await loadHistory().catch(() => null);
  const up = (x) => (x.up ? `<span class="tag ok">Chạy · ${x.ms}ms</span>` : `<span class="tag bad">${esc(x.error ?? `HTTP ${x.status}`)}</span>`);
  const okN = sum.filter((s) => s.status === "connected").length;
  const ssoN = Object.values(state.sso).filter((s) => s.ok).length;
  const apN = ap ? ap.modules.filter((m) => m.status === "connected").length : 0;
  const days = Object.keys(state.history ?? {}).length;
  const kpi = (cls, ic, label, val, sub) => `<div class="kpi ${cls}">${tile(cls, ic)}<div class="kpi-body"><div class="kpi-label">${label}</div><div class="kpi-value num">${val}</div><div class="kpi-sub">${sub}</div></div></div>`;
  $("#conn").innerHTML = `<div class="kpis" style="margin-top:0">
      ${kpi("blue", "database", "Nguồn số liệu", `${okN}/${state.modules.length}`, "Đúng hợp đồng summary")}
      ${kpi("green", "shield", "Đăng nhập một lần", Object.keys(state.sso).length ? `${ssoN}/${state.modules.length}` : "—", Object.keys(state.sso).length ? "Ở lần đăng nhập gần nhất" : "Bấm Thử lại để kiểm tra")}
      ${kpi("purple", "check", "Hàng chờ phê duyệt", `${apN}/${state.modules.length}`, "Hệ thống trả được hàng chờ")}
      ${kpi("cyan", "calendar", "Lịch sử số liệu", nf.format(days), "Ngày đã lưu để so sánh")}
    </div>
    <section class="panel"><div class="table-scroll"><table><thead><tr><th>Hệ thống</th><th>Web</th><th>API</th><th>Số liệu</th><th>Phê duyệt</th><th>Tài khoản trong app</th><th>Đăng nhập một lần</th></tr></thead><tbody>${state.modules.map((m) => {
      const h = st.data.find((x) => x.id === m.id), s = sum.find((x) => x.id === m.id), sso = state.sso[m.id], a = ap?.modules.find((x) => x.id === m.id);
      const sb = s.status === "connected" ? `<span class="tag ok">${s.metrics.length} chỉ số</span>` : `<span class="tag ${s.status === "offline" ? "bad" : "warn"}">${esc(s.error)}</span>`;
      const ab = !a ? `<span class="tag mute">—</span>` : a.status === "connected" ? `<span class="tag ok">${a.total} đang chờ</span>` : `<span class="tag warn">${esc(a.error)}</span>`;
      const ssoCell = sso ? (sso.ok ? `<span class="tag ok">Đã cấp phiên</span>` : `<span class="tag bad">${esc(sso.error)}</span>`) : `<span class="tag mute">Chưa thử</span>`;
      return `<tr><td><span class="modcell">${modTile(m.id)}<span>${esc(m.short)}<div class="sub" style="font-weight:500">${esc(m.repo)}</div></span></span></td><td>${up(h.web)}<div class="sub">:${m.webPort}</div></td><td>${up(h.api)}<div class="sub">:${m.apiPort}</div></td><td>${sb}</td><td>${ab}</td><td><code>${esc(me.data.accounts[m.id] ?? "chưa gán")}</code></td><td>${ssoCell} <button class="btn sm" data-sso="${m.id}">Thử lại</button></td></tr>`;
    }).join("")}</tbody></table></div></section>
    <div class="notice">Mức kết nối: đọc số liệu thật và hàng chờ phê duyệt qua adapter, đăng nhập một lần bằng assertion ký HMAC; quyền vẫn do từng hệ thống kiểm. Chưa có luồng ghi xuyên hệ thống (outbox/sự kiện), xem docs/ROADMAP.md.</div>`;
  $("#conn").querySelectorAll("[data-sso]").forEach((b) => (b.onclick = async () => {
    const id = b.dataset.sso;
    try { const r = await api(`/api/one/sso/${id}`, { method: "POST", body: "{}" }); state.sso[id] = r.data; }
    catch (e) { state.sso[id] = e.body?.data ?? { ok: false, error: e.message }; }
    viewConnections(el);
  }));
}

function viewDesign(el) {
  el.innerHTML = `<div class="hero" style="margin-bottom:16px"><div class="hero-main"><h1>Atlas thiết kế 60 màn</h1><p>Thiết kế mục tiêu với số liệu minh hoạ. Màn đã chạy thật: Tổng quan, Ứng dụng, Phê duyệt, Trung tâm kết nối và giao diện của 10 hệ thống.</p></div><button class="pill white" onclick="window.open('/design/TAKI_ONE_60_MAN_HINH.html','_blank','noopener')">${icon("external", 20)} Mở tab riêng</button></div>
  <div class="frame-wrap"><iframe title="Atlas" src="/design/TAKI_ONE_60_MAN_HINH.html"></iframe></div>`;
}

/* ---------- Bảng lệnh ⌘K ---------- */
function paletteItems() {
  const items = [["Tổng quan CEO", "/"], ["Hệ sinh thái ứng dụng", "/apps"], ["Trung tâm phê duyệt", "/approvals"], ["Trung tâm kết nối", "/connections"], ["Thiết kế 60 màn", "/design"]].map(([label, go]) => ({ label, hint: "TAKI ONE", go }));
  for (const m of state.modules) {
    items.push({ label: m.name, hint: "Ứng dụng", go: `/app/${m.id}` });
    const sm = summaryOf(m.id), seen = new Set();
    for (const l of [...(sm?.nav ?? []).flatMap((g) => g.items.map((i) => ({ ...i, group: g.group }))), ...(sm?.links ?? [])]) {
      if (seen.has(l.path)) continue;
      seen.add(l.path);
      items.push({ label: `${m.short} › ${l.group ? `${l.group} › ` : ""}${l.label}`, hint: l.path, go: `/app/${m.id}?p=${encodeURIComponent(l.path)}` });
    }
    for (const x of sm?.status === "connected" ? sm.metrics : []) items.push({ label: `${x.label}: ${fmt(x)}`, hint: m.short, go: `/app/${m.id}` });
  }
  for (const a of state.approvals?.items ?? []) items.push({ label: `Duyệt: ${a.title}`, hint: modOf(a.moduleId)?.short, go: `/app/${a.moduleId}?p=${encodeURIComponent(a.path)}` });
  return items;
}
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase();
function openPalette() {
  const dlg = $("#palette"), input = $("#palette-input"), list = $("#palette-list");
  let sel = 0, shown = [], remote = [], timer = null, seq = 0, loading = false;
  const draw = () => {
    const q = norm(input.value.trim());
    const pages = paletteItems().filter((i) => !q || norm(i.label + " " + i.hint).includes(q)).slice(0, q ? 8 : 30);
    const data = remote.flatMap((g) => g.items.map((i) => ({ label: i.title, hint: `${modOf(g.id)?.short ?? g.id} · ${i.type}${i.subtitle ? " · " + i.subtitle : ""}`, go: `/app/${g.id}?p=${encodeURIComponent(i.path)}`, data: true })));
    shown = [...data, ...pages];
    sel = Math.min(sel, Math.max(shown.length - 1, 0));
    const row = (i, k) => `<li><button data-k="${k}" class="${k === sel ? "sel" : ""}">${i.data ? "🔎 " : ""}${esc(i.label)}<small>${esc(i.hint)}</small></button></li>`;
    list.innerHTML = (data.length ? `<li class="sub" style="padding:8px 14px 2px">Dữ liệu trong 10 hệ</li>` : "") + data.map((i, k) => row(i, k)).join("") +
      (pages.length ? `<li class="sub" style="padding:8px 14px 2px">Trang và chỉ số</li>` : "") + pages.map((i, k) => row(i, k + data.length)).join("") +
      (loading ? `<li class="sub" style="padding:10px 14px">Đang tìm trong 10 hệ…</li>` : "") +
      (!shown.length && !loading ? `<li class="sub" style="padding:14px">Không tìm thấy</li>` : "");
  };
  const fetchRemote = () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { remote = []; loading = false; draw(); return; }
    loading = true; draw();
    timer = setTimeout(async () => {
      const my = ++seq;
      try { const r = await api(`/api/one/search?q=${encodeURIComponent(q)}`); if (my === seq) remote = r.data; } catch { if (my === seq) remote = []; }
      if (my === seq) { loading = false; draw(); }
    }, 300);
  };
  const go = (i) => { if (!i) return; dlg.close(); location.hash = i.go; };
  input.value = ""; remote = []; draw(); dlg.showModal(); input.focus();
  input.oninput = () => { sel = 0; draw(); fetchRemote(); };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown") { sel = Math.min(sel + 1, shown.length - 1); draw(); e.preventDefault(); }
    if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    if (e.key === "Enter") go(shown[sel]);
  };
  list.onclick = (e) => { const b = e.target.closest("[data-k]"); if (b) go(shown[Number(b.dataset.k)]); };
}
$("#search-open").addEventListener("click", openPalette);
document.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !$("#shell").hidden) { e.preventDefault(); openPalette(); } });


/* ---------- A02 · Doanh thu & Dòng tiền (nguồn: hệ Đơn hàng, BRIDGE_CONTRACT mục 7) ---------- */
function barChart(months) {
  const W = 760, H = 250, L = 84, R = 16, T = 16, B = 34, n = months.length;
  const max = Math.max(1, ...months.flatMap((m) => [m.obligationVnd ?? 0, m.collectedVnd ?? 0])) * 1.1;
  const y = (v) => T + (H - T - B) * (1 - v / max), slot = (W - L - R) / Math.max(n, 1), bw = Math.min(28, slot / 3);
  const grid = [0, 1, 2, 3, 4].map((k) => { const v = (max * k) / 4, yy = y(v); return `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#e7eef8"/><text x="${L - 8}" y="${yy + 4}" font-size="11" fill="#6b7b92" text-anchor="end">${esc(money(v))}</text>`; }).join("");
  const bars = months.map((m, i) => {
    const cx = L + slot * i + slot / 2;
    const b = (v, dx, c) => (Number.isFinite(v) ? `<rect x="${cx + dx}" y="${y(v)}" width="${bw}" height="${H - B - y(v)}" rx="5" fill="${c}"><title>${esc(fullVnd(v))}</title></rect>` : "");
    return b(m.obligationVnd, -bw - 2, "#2f6bff") + b(m.collectedVnd, 2, "#18c08f") + `<text x="${cx}" y="${H - 10}" font-size="11.5" fill="#55667f" text-anchor="middle">Th ${esc(m.month.slice(5))}/${esc(m.month.slice(2, 4))}</text>`;
  }).join("");
  return `<svg class="bars" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Giá trị đơn và tiền thu theo tháng">${grid}${bars}</svg>`;
}
function donut(parts) {
  const total = parts.reduce((a, p) => a + p.v, 0), C = 2 * Math.PI * 52;
  let off = 0;
  const arcs = total ? parts.map((p) => { const len = (p.v / total) * C, a = `<circle r="52" cx="70" cy="70" fill="none" stroke="${p.c}" stroke-width="18" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"/>`; off += len; return a; }).join("") : `<circle r="52" cx="70" cy="70" fill="none" stroke="#eef2f8" stroke-width="18"/>`;
  return `<svg viewBox="0 0 140 140" width="150" height="150" role="img" aria-label="Cơ cấu tuổi nợ">${arcs}<text x="70" y="68" text-anchor="middle" font-size="17" font-weight="800" fill="#0b2a6b">${esc(money(total))}</text><text x="70" y="86" text-anchor="middle" font-size="10" fill="#6b7b92">Tổng còn phải thu</text></svg>`;
}
async function viewFinance(el) {
  const tabs = `<div class="tabbar"><a class="on" href="#/finance">${icon("chart", 18)} Doanh thu &amp; Dòng tiền</a><a href="#/app/orders?p=${encodeURIComponent("/receivables")}">${icon("wallet", 18)} Công nợ phải thu</a><a href="#/app/orders?p=${encodeURIComponent("/reconciliation")}">${icon("refresh", 18)} Đối soát thanh toán</a><a href="#/app/orders?p=${encodeURIComponent("/reports")}">${icon("trend", 18)} Báo cáo</a></div>`;
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Doanh thu &amp; Dòng tiền</h1><p>Kiểm soát giá trị đơn, tiền thu, công nợ và thanh khoản. Nguồn: hệ Đơn hàng.</p>${tabs}</div><div class="datepill">${icon("calendar", 20)} <span id="fin-asof">Đang tải…</span></div></div><div id="fin"><div class="notice">Đang đọc số liệu tài chính…</div></div>`;
  const f = (await api("/api/one/finance")).data;
  const box = $("#fin");
  if (!box) return;
  if (f.status !== "connected") { box.innerHTML = `<div class="notice amber">Chưa đọc được số liệu tài chính: ${esc(f.error ?? f.status)}.</div>`; $("#fin-asof").textContent = "Chưa có"; return; }
  $("#fin-asof").textContent = f.asOf ? `Chốt ${f.asOf.split("-").reverse().join("/")}` : "Chưa có ngày chốt";
  const T = f.totals, rate = T.obligationVnd ? (T.collectedVnd / T.obligationVnd) * 100 : null;
  const k = (cls, ic, label, v, sub) => `<div class="kpi ${cls}">${tile(cls, ic)}<div class="kpi-body"><div class="kpi-label">${esc(label)}</div><div class="kpi-value num" title="${v === null ? "" : esc(fullVnd(v))}">${v === null ? "Chưa có" : esc(money(v))}</div><div class="kpi-sub">${sub}</div></div></div>`;
  const C = ["#2f6bff", "#18c08f", "#f7b84a", "#ff8a3d", "#ff5d73", "#8b5cf6"];
  const aging = f.aging.filter((a) => a.amountVnd > 0 || a.count > 0);
  const agingTotal = f.aging.reduce((s, a) => s + a.amountVnd, 0);
  const months = f.months;
  box.innerHTML = `<div class="kpis">
      ${k("blue", "database", "Giá trị đơn", T.obligationVnd, esc(`Bộ dữ liệu ${f.dataset ?? "mặc định"}`))}
      ${k("green", "wallet", "Đã thu ròng", T.collectedVnd, rate === null ? "Chưa có tỷ lệ" : esc(`${nf.format(Math.round(rate * 10) / 10)}% giá trị đơn`))}
      ${k("purple", "file", "Công nợ phải thu", T.receivableVnd, T.overdueVnd ? `<span class="down">Quá hạn ${esc(fullVnd(T.overdueVnd))}</span>` : "Không có quá hạn")}
      ${k("cyan", "alert", "Tiền thu chưa phân bổ", T.unallocatedVnd, "Chưa trừ vào nợ đơn nào")}
    </div>
    <div class="row r-2-1">
      <section class="panel"><div class="panel-head"><div><h2>Giá trị đơn và tiền thu theo tháng</h2><div class="sub">Số thật theo tháng xác nhận đơn và tháng thu tiền</div></div><div class="legend"><span><i style="background:#2f6bff"></i>Giá trị đơn</span><span><i style="background:#18c08f"></i>Tiền thu ròng</span></div></div>
        <div class="panel-body">${months.length ? barChart(months) : `<div class="empty-box">Chưa có dữ liệu theo tháng.</div>`}${months.length === 1 ? `<p class="sub" style="margin-top:8px">Mới có dữ liệu của 1 tháng; biểu đồ sẽ đầy dần, không dùng số minh hoạ.</p>` : ""}</div></section>
      <section class="panel"><div class="panel-head"><div><h2>Cơ cấu công nợ (tuổi nợ)</h2><div class="sub">Theo hạn từng đợt thu tại ngày chốt</div></div></div>
        <div class="panel-body aging">${donut(aging.map((a, i) => ({ v: a.amountVnd, c: C[i % C.length] })))}
          <table><thead><tr><th>Nhóm tuổi nợ</th><th style="text-align:right">Giá trị</th><th style="text-align:right">Tỷ trọng</th></tr></thead><tbody>${aging.map((a, i) => `<tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${C[i % C.length]};margin-right:8px"></i>${esc(a.label)}</td><td class="r num">${esc(money(a.amountVnd))}</td><td class="r">${agingTotal ? esc(nf.format(Math.round((a.amountVnd / agingTotal) * 1000) / 10)) + "%" : "—"}</td></tr>`).join("") || `<tr><td colspan="3">Không có công nợ.</td></tr>`}</tbody></table></div></section>
    </div>
    <div class="row r-2-1">
      <section class="panel"><div class="panel-head"><div><h2>Phân tách giá trị đơn và tiền thu</h2><div class="sub">Theo tháng (đơn vị: đồng)</div></div></div><div class="panel-body table-scroll"><table><thead><tr><th>Chỉ tiêu</th>${months.map((m) => `<th style="text-align:right">Tháng ${esc(m.month.slice(5))}/${esc(m.month.slice(0, 4))}</th>`).join("")}</tr></thead><tbody>
        <tr><td><b>Giá trị đơn</b></td>${months.map((m) => `<td class="r num">${m.obligationVnd === null ? "Chưa có" : esc(nf.format(m.obligationVnd))}</td>`).join("")}</tr>
        <tr><td><b>Tiền thu ròng</b></td>${months.map((m) => `<td class="r num">${m.collectedVnd === null ? "Chưa có" : esc(nf.format(m.collectedVnd))}</td>`).join("")}</tr>
        <tr><td><b>Tỷ lệ thu / giá trị đơn</b></td>${months.map((m) => `<td class="r">${m.obligationVnd ? esc(nf.format(Math.round((m.collectedVnd / m.obligationVnd) * 1000) / 10)) + "%" : "—"}</td>`).join("")}</tr>
      </tbody></table></div></section>
      <section class="panel summary-dark"><div class="panel-head"><div><h2>Tóm tắt tài chính</h2><div class="sub">${esc(f.asOf ? `Chốt ngày ${f.asOf.split("-").reverse().join("/")}` : "")} · tài khoản ${esc(f.account ?? "")}</div></div></div><div class="panel-body">
        <dl><dt>Giá trị đơn đã xác nhận</dt><dd>${esc(fullVnd(T.obligationVnd ?? 0))}</dd><dt>Đã thu ròng</dt><dd>${esc(fullVnd(T.collectedVnd ?? 0))}</dd><dt>Công nợ phải thu</dt><dd>${esc(fullVnd(T.receivableVnd ?? 0))}</dd><dt>Trong đó quá hạn</dt><dd>${esc(fullVnd(T.overdueVnd ?? 0))}</dd></dl>
        <div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap"><button class="btn" data-go="/app/orders?p=${encodeURIComponent("/receivables")}">${icon("file", 18)} Xem công nợ</button><button class="btn" data-go="/app/orders?p=${encodeURIComponent("/reports")}">${icon("chart", 18)} Báo cáo trong hệ Đơn hàng</button></div>
        <p style="margin:14px 0 0;font-size:12.5px;opacity:.85">Không có "biên lợi nhuận": hệ Đơn hàng không lưu giá vốn, nên TAKI ONE không tự tính.</p></div></section>
    </div>
    <section class="panel"><div class="panel-head"><div><h2>Đối soát công nợ (đơn hàng – đợt thu – thanh toán)</h2><div class="sub">${f.receivables.length} đợt còn phải thu · bấm một dòng để mở đơn trong hệ Đơn hàng</div></div></div>
      <div class="panel-body table-scroll"><table><thead><tr><th>Đơn hàng</th><th>Khách hàng</th><th>Hạn thanh toán</th><th style="text-align:right">Giá trị đợt</th><th style="text-align:right">Đã thu</th><th style="text-align:right">Còn phải thu</th><th>Nhóm tuổi nợ</th><th>Phụ trách</th><th>Trạng thái</th></tr></thead><tbody>
      ${f.receivables.map((r) => `<tr style="cursor:pointer" data-go="/app/orders?p=${encodeURIComponent(r.path)}"><td><b style="color:#0755ec">${esc(r.orderCode)}</b><div class="sub">${esc(r.installment ?? "")}</div></td><td>${esc(r.customer ?? "Chưa có")}</td><td>${r.dueDate ? esc(r.dueDate.split("-").reverse().join("/")) : "Chưa xác định"}</td><td class="r num">${r.amountVnd === null ? "—" : esc(nf.format(r.amountVnd))}</td><td class="r num">${r.paidVnd === null ? "—" : esc(nf.format(r.paidVnd))}</td><td class="r num"><b>${r.remainingVnd === null ? "—" : esc(nf.format(r.remainingVnd))}</b></td><td>${esc(r.bucket ?? "")}</td><td>${esc(r.owner ?? "Chưa có")}</td><td><span class="chip ${r.tone}">${esc(r.status ?? "")}</span></td></tr>`).join("") || `<tr><td colspan="9"><div class="empty-box">Không còn công nợ.</div></td></tr>`}
      </tbody></table></div></section>`;
  bindGo(box);
}

/* ---------- N02 · Ma trận phân quyền (chỉ đọc, BRIDGE_CONTRACT mục 6) ---------- */
async function viewAccess(el) {
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Phân quyền theo hệ thống</h1><p>Quyền thật của tài khoản TAKI ONE đang dùng trong từng hệ. Đổi quyền làm trong trang quản trị của hệ đó.</p>
    <div class="tabbar"><a class="on" href="#/access">${icon("shield", 18)} Ma trận quyền</a><a href="#/connections">${icon("share", 18)} Tài khoản &amp; kết nối</a></div></div>
    <div class="datepill">${icon("person", 20)} ${esc(state.me?.email ?? "")}</div></div><div id="acc"><div class="notice">Đang đọc quyền…</div></div>`;
  await loadSummaries(true).catch(() => null);
  const box = $("#acc");
  if (!box) return;
  const COLS = [["read", "Xem"], ["create", "Tạo / sửa"], ["approve", "Phê duyệt"], ["export", "Xuất dữ liệu"], ["admin", "Quản trị"]];
  const rows = state.modules.map((m) => ({ m, s: summaryOf(m.id), a: summaryOf(m.id)?.access ?? null }));
  const declared = rows.filter((r) => r.a);
  const cell = (v) => (v === true ? `<span class="cell yes" title="Có">${icon("check", 20, 2.4)}</span>` : `<span class="cell no" title="Không">${icon("shield", 18)}</span>`);
  const sens = declared.filter((r) => r.a.sensitive.length);
  const noMfa = declared.filter((r) => r.a.mfa === false).map((r) => r.m.short);
  box.innerHTML = `
    <section class="panel"><div class="panel-head"><div><h2>Ứng dụng / hệ thống (${state.modules.length})</h2><div class="sub">${declared.length}/${state.modules.length} hệ đã khai báo quyền qua cầu nối</div></div></div>
      <div class="panel-body table-scroll"><table class="matrix"><thead><tr><th>Hệ thống · tài khoản · vai trò</th>${COLS.map(([, l]) => `<th>${l}</th>`).join("")}</tr></thead><tbody>
      ${rows.map(({ m, s, a }) => `<tr><td><span class="modcell">${modTile(m.id)}<span><b>${esc(m.short)}</b><div class="sub">${esc(a?.account ?? state.accounts[m.id] ?? "chưa gán")}${a?.roles.length ? " · " + esc(a.roles.map((r) => r.label).join(", ")) : ""}</div></span></span></td>${a ? COLS.map(([key]) => `<td>${cell(a.can[key])}</td>`).join("") : `<td colspan="5"><span class="cell na">${esc(s?.status === "connected" ? "Hệ chưa khai báo quyền" : s?.error ?? "Chưa kết nối")}</span></td>`}</tr>`).join("")}
      </tbody></table></div></section>
    <div class="row" style="grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) minmax(0,1fr);margin-top:18px">
      <section class="panel"><div class="panel-head"><div><h2>Truy cập dữ liệu nhạy cảm</h2><div class="sub">Nhóm dữ liệu tài khoản đang dùng đọc được, theo hệ</div></div></div><div class="panel-body">${sens.length ? sens.map((r) => `<div style="margin-bottom:10px"><b>${esc(r.m.short)}</b><div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px">${r.a.sensitive.map((x) => `<span class="chip warning">${esc(x)}</span>`).join("")}</div></div>`).join("") : `<div class="empty-box">Chưa hệ nào khai báo.</div>`}</div></section>
      <section class="panel"><div class="panel-head"><div><h2>Bảo vệ truy cập</h2><div class="sub">Theo khai báo của từng hệ</div></div></div><div class="panel-body">
        <p style="margin:0 0 8px"><b>Xác thực 2 lớp (MFA):</b> ${declared.filter((r) => r.a.mfa === true).map((r) => esc(r.m.short)).join(", ") || "không hệ nào bật cho tài khoản đang dùng"}.</p>
        ${noMfa.length ? `<p style="margin:0 0 8px">Chưa bật MFA: ${esc(noMfa.join(", "))}.</p>` : ""}
        <p style="margin:0">Phiên TAKI ONE: đăng nhập lại khi khởi động lại vỏ; phiên từng hệ tự cấp lại khi hết hạn.</p></div></section>
      <section class="panel"><div class="panel-head"><div><h2>Sửa quyền</h2><div class="sub">Mở trang quản trị vai trò của hệ</div></div></div><div class="panel-body" style="display:flex;flex-wrap:wrap;gap:8px">${declared.filter((r) => r.a.adminPath).map((r) => `<button class="btn" data-go="/app/${r.m.id}?p=${encodeURIComponent(r.a.adminPath)}">${esc(r.m.short)}</button>`).join("") || `<span class="sub">Chưa có hệ nào khai báo trang quản trị.</span>`}</div></section>
    </div>
    <div class="notice">Ma trận chỉ đọc. TAKI ONE không ghi quyền vào các hệ; mỗi hệ tự kiểm quyền và ghi nhật ký kiểm toán.</div>`;
  bindGo(box);
}


/* ---------- Trang đang xem (dùng cho góp ý và trợ lý) ---------- */
function pageContext() {
  const id = currentApp();
  const title = document.title.replace(/ · TAKI ONE$/, "");
  if (id) return { module: id, path: state.appPath[id] ?? "/", title: `${modOf(id)?.short ?? id} · ${title}` };
  return { module: "shell", path: (location.hash.slice(1) || "/").split("?")[0], title: `TAKI ONE · ${$("#view h1")?.textContent ?? title}` };
}

/* ---------- Góp ý trang này (mọi trang con của 10 hệ + vỏ) ---------- */
const FB_KIND_LABEL = { bug: "Lỗi", idea: "Đề xuất", data: "Số liệu sai", ux: "Khó dùng", praise: "Khen" };
const fb = { rating: 0, kind: null, ctx: null };
function openFeedback() {
  fb.rating = 0; fb.kind = null; fb.ctx = pageContext();
  $("#fb-page").textContent = `${fb.ctx.title} — ${fb.ctx.path}`;
  $("#fb-text").value = ""; $("#fb-err").textContent = "";
  paintFb();
  $("#fb-dialog").showModal();
}
function paintFb() {
  $("#fb-stars").innerHTML = [1, 2, 3, 4, 5].map((n) => `<button type="button" role="radio" aria-checked="${fb.rating === n}" aria-label="${n} sao" class="${n <= fb.rating ? "on" : ""}" data-r="${n}">★</button>`).join("");
  $("#fb-kinds").innerHTML = Object.entries(FB_KIND_LABEL).map(([k, l]) => `<button type="button" class="${fb.kind === k ? "on" : ""}" data-k="${k}">${l}</button>`).join("");
  $("#fb-stars").querySelectorAll("button").forEach((b) => (b.onclick = () => { fb.rating = +b.dataset.r; paintFb(); }));
  $("#fb-kinds").querySelectorAll("button").forEach((b) => (b.onclick = () => { fb.kind = b.dataset.k; paintFb(); }));
}
$("#fab-fb").addEventListener("click", openFeedback);
$("#fb-cancel").addEventListener("click", () => $("#fb-dialog").close());
$("#fb-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/one/feedback", { method: "POST", body: JSON.stringify({ module: fb.ctx.module, path: fb.ctx.path, pageTitle: fb.ctx.title, rating: fb.rating || null, kind: fb.kind, text: $("#fb-text").value }) });
    $("#fb-dialog").close();
    toast("Đã gửi góp ý. Theo dõi xử lý ở Vòng cải tiến.");
    if ((location.hash.slice(1) || "/").startsWith("/improve")) route();
  } catch (err) { $("#fb-err").textContent = err.body?.message ?? err.message; }
});

/* ---------- Trợ lý AI ở góc ---------- */
const chat = { history: [], busy: false };
function draftsOf(text) {
  const out = [];
  for (const m of text.matchAll(/\[\[nháp-việc:(\{[\s\S]*?\})\]\]/g)) { try { const d = JSON.parse(m[1]); if (d && typeof d.title === "string") out.push(d); } catch {} }
  return out;
}
function renderAnswer(text, final = true) {
  let h = esc(text.replace(/\[\[nháp-việc:\{[\s\S]*?\}\]\]/g, "").replace(/\[\[nháp-việc:[\s\S]*$/, final ? "" : "…"));
  h = h.replace(/\[\[mở:([a-z]+):(\/[^\]\s]*)\]\]/g, (_, mod, path) => (mod === "shell" || modOf(mod)) ? `<a class="go" data-go="${mod === "shell" ? path : `/app/${mod}?p=${encodeURIComponent(path)}`}">Mở ${esc(mod === "shell" ? "trang" : modOf(mod).short)} ${esc(path)}</a>` : "");
  h = h.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>").replace(/^- /gm, "• ");
  h = h.replace(/\[(N\d+|B\d+|S-[a-z]+)\]/g, '<b style="color:#0755ec">[$1]</b>');
  return h;
}
function addMsg(cls, html) { const d = document.createElement("div"); d.className = `msg ${cls}`; d.innerHTML = html; $("#ai-log").append(d); $("#ai-log").scrollTop = 1e9; bindGo(d); return d; }
function bindVotes(el, id) {
  el.querySelectorAll("[data-v]").forEach((b) => (b.onclick = async () => {
    const v = b.dataset.v;
    if (v === "down" && !el.querySelector(".fix")) {
      const f = document.createElement("div"); f.className = "fix";
      f.innerHTML = `<textarea rows="2" placeholder="Câu trả lời đúng là gì? (không bắt buộc, quản trị sẽ duyệt)"></textarea><button class="btn xs primary">Gửi</button>`;
      el.append(f);
      f.querySelector("button").onclick = async () => { try { await api("/api/one/ai/vote", { method: "POST", body: JSON.stringify({ id, vote: "down", correction: f.querySelector("textarea").value }) }); f.remove(); b.classList.add("on"); toast("Đã chuyển vào hàng bài học chờ duyệt"); } catch (e) { toast(e.body?.message ?? e.message); } };
      return;
    }
    if (v === "up") { try { await api("/api/one/ai/vote", { method: "POST", body: JSON.stringify({ id, vote: "up" }) }); b.classList.add("on"); } catch (e) { toast(e.body?.message ?? e.message); } }
  }));
}
function draftCards(el, drafts) {
  for (const d of drafts) {
    const c = document.createElement("div");
    c.className = "fbcard"; c.style.marginTop = "8px";
    c.innerHTML = `<b>📝 Nháp công việc</b><div style="margin-top:4px"><b>${esc(d.title)}</b></div>${d.description ? `<div class="meta">${esc(d.description)}</div>` : ""}${d.dueDate ? `<div class="meta">Hạn: ${esc(d.dueDate)}</div>` : ""}<div class="acts"><button class="btn xs primary">Duyệt: tạo trong Workspace</button><button class="btn xs">Bỏ</button></div>`;
    const key = crypto.randomUUID?.() ?? String(Math.random());
    const [ok, no] = c.querySelectorAll("button");
    ok.onclick = async () => {
      ok.disabled = true; ok.textContent = "Đang tạo…";
      try { const r = (await api("/api/one/ai/draft/task", { method: "POST", body: JSON.stringify({ ...d, key }) })).data; c.querySelector(".acts").innerHTML = `<span class="chip success">Đã tạo</span> <a class="go" data-go="/app/workspace?p=${encodeURIComponent(r.path)}">Mở công việc</a>`; bindGo(c); }
      catch (e) { ok.disabled = false; ok.textContent = "Thử lại"; toast(e.body?.message ?? e.message); }
    };
    no.onclick = () => c.remove();
    el.append(c);
  }
}
function finishAnswer(el, r) {
  const used = (r.sources ?? []).filter((src) => r.answer.includes(`[${src.ref}]`));
  const src = used.length ? `<div class="src">Nguồn: ${used.map((x) => `<span>[${esc(x.ref)}] ${x.path && x.module !== "upload" ? `<a data-go="/app/${esc(x.module)}?p=${encodeURIComponent(x.path)}">${esc(x.title)}</a>` : esc(x.title)}${x.demo ? " (mô phỏng)" : ""}</span>`).join(" · ")}</div>` : "";
  el.innerHTML = `${renderAnswer(r.answer)}${src}${r.id ? `<div class="votes">${r.lessonsUsed ? `Dùng ${r.lessonsUsed} bài học · ` : ""}${r.ms ? `${(r.ms / 1000).toFixed(1)} giây · ` : ""}Đúng chưa? <button data-v="up">👍</button><button data-v="down">👎</button></div>` : ""}`;
  bindGo(el);
  draftCards(el, draftsOf(r.answer));
  if (r.id) bindVotes(el, r.id);
}
async function askAI(q) {
  if (chat.busy || !q.trim()) return;
  chat.busy = true;
  addMsg("me", esc(q));
  const el = addMsg("ai", `<span class="typing">Trợ lý đang đọc DNA, sản phẩm và số liệu…</span>`);
  const ctx = pageContext();
  let text = "";
  try {
    const res = await fetch("/api/one/ai/stream", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: q, page: `${ctx.title} (${ctx.module}:${ctx.path})`, history: chat.history }) });
    if (res.status === 401) { showLogin(); return; }
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = "", done = null;
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let j; try { j = JSON.parse(line); } catch { continue; }
        if (j.t === "delta") { text += j.text; el.innerHTML = renderAnswer(text, false); $("#ai-log").scrollTop = 1e9; }
        else if (j.t === "done") done = j;
      }
    }
    if (!done) throw new Error("Mất kết nối khi đang trả lời");
    if (done.error) { el.className = "msg err"; el.textContent = done.message ?? done.error; return; }
    chat.history.push({ role: "user", content: q }, { role: "assistant", content: done.answer });
    chat.history = chat.history.slice(-8);
    finishAnswer(el, done);
    $("#ai-log").scrollTop = 1e9;
  } catch (e) { el.className = "msg err"; el.textContent = e.body?.message ?? e.message; }
  finally { chat.busy = false; }
}
async function loadChat() {
  try {
    const h = (await api("/api/one/ai/history")).data;
    if (!h.length) return false;
    addMsg("ai", `<span class="sub">Tiếp tục cuộc trò chuyện trước (${h.length / 2} câu).</span>`);
    for (const m of h) { if (m.role === "user") addMsg("me", esc(m.content)); else finishAnswer(addMsg("ai", ""), { answer: m.content, sources: m.sources ?? [], id: null }); }
    chat.history = h.slice(-8).map(({ role, content }) => ({ role, content }));
    return true;
  } catch { return false; }
}
const GREET = "Chào bạn. Tôi trả lời dựa trên DNA doanh nghiệp, danh mục sản phẩm, quy trình đã nạp, bài học đã duyệt và số liệu sống của 10 hệ, theo đúng quyền của bạn. Tôi chỉ đọc; nhờ tôi giao việc thì tôi soạn nháp để bạn duyệt. Câu trả lời nào sai, bấm 👎 và ghi câu đúng để tôi học.";
$("#ai-new").addEventListener("click", async () => { await api("/api/one/ai/history/clear", { method: "POST", body: "{}" }).catch(() => null); chat.history = []; $("#ai-log").innerHTML = ""; addMsg("ai", GREET); });
$("#fab-ai").addEventListener("click", async () => {
  const p = $("#ai-panel"); p.hidden = !p.hidden;
  if (!p.hidden) {
    if (!$("#ai-log").children.length && !(await loadChat())) addMsg("ai", GREET);
    $("#ai-q").focus();
  }
});
$("#ai-close").addEventListener("click", () => ($("#ai-panel").hidden = true));
$("#ai-form").addEventListener("submit", (e) => { e.preventDefault(); const q = $("#ai-q").value; $("#ai-q").value = ""; askAI(q); });
$("#ai-q").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#ai-form").requestSubmit(); } });

/* ---------- Nạp DNA doanh nghiệp & sản phẩm ---------- */
async function viewBrain(el) {
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Nạp DNA doanh nghiệp &amp; sản phẩm</h1><p>Bộ não của Trợ lý TAKI ONE: chỉ trả lời từ những gì nạp ở đây, bài học đã duyệt và số liệu sống của 10 hệ.</p>
    <div class="tabbar"><a class="on" href="#/brain">${icon("book", 18)} Nguồn tri thức</a><a href="#/improve">${icon("refresh", 18)} Vòng cải tiến</a></div></div><div class="datepill" id="br-engine">${icon("sparkles", 20)} …</div></div><div id="br"><div class="notice">Đang đọc…</div></div>`;
  const d = (await api("/api/one/brain")).data;
  const box = $("#br"); if (!box) return;
  $("#br-engine").innerHTML = `${icon("sparkles", 20)} ${esc(d.engine)}`;
  const src = (id, label, kind) => { const s = d.sources[id]; return `<div class="aprow">${modTile(id)}<div class="txt"><strong>${esc(label)}</strong><small>${s ? `${s.count} mục ${kind} · đồng bộ ${esc(new Date(s.syncedAt).toLocaleString("vi-VN"))} · tài khoản ${esc(s.account ?? "")}` : "Chưa đồng bộ"}</small></div></div>`; };
  const k = (cls, ic, label, v, sub) => `<div class="kpi ${cls}">${tile(cls, ic)}<div class="kpi-body"><div class="kpi-label">${esc(label)}</div><div class="kpi-value num">${esc(String(v))}</div><div class="kpi-sub">${esc(sub)}</div></div></div>`;
  box.innerHTML = `<div class="kpis">${k("blue", "book", "Mục DNA", d.counts.dna, "Từ hệ Tri thức và nạp tay")}${k("green", "cart", "Sản phẩm", d.counts.product, "Từ CRM và nạp tay")}${k("purple", "check", "Bài học đã duyệt", d.counts.lessons, `${d.counts.lessonsPending} bài chờ duyệt`)}${k("cyan", "file", "Tài liệu nạp tay", d.counts.uploads, "Đoạn văn đã cắt nhỏ")}</div>
    <div class="row r-2-1">
      <section class="panel"><div class="panel-head"><div><h2>Nạp tay tài liệu DNA hoặc sản phẩm</h2><div class="sub">Dán nội dung văn bản (sứ mệnh, giá trị cốt lõi, chân dung khách, bảng sản phẩm, chính sách bán…). Chỉ nạp số liệu đã chốt.</div></div></div>
        <div class="panel-body">${d.canManage ? `<form id="up-form" style="display:grid;gap:10px">
          <div style="display:flex;gap:8px;flex-wrap:wrap"><select id="up-kind" class="btn"><option value="dna">DNA doanh nghiệp</option><option value="product">Sản phẩm / bảng giá</option><option value="sop">Quy trình / chính sách</option></select><label style="display:flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" id="up-unconf"/> Chưa chốt</label><input id="up-title" placeholder="Tiêu đề, vd: Sứ mệnh và giá trị cốt lõi TAKI" maxlength="200" style="flex:1;min-width:220px;border:1px solid #d6e2f5;border-radius:12px;padding:0 12px;min-height:42px;font:inherit"/></div>
          <textarea id="up-text" rows="9" maxlength="60000" placeholder="Dán nội dung ở đây. Đoạn dài sẽ tự cắt theo đoạn văn." style="font:inherit;border:1px solid #d6e2f5;border-radius:12px;padding:10px"></textarea>
          <div style="display:flex;gap:8px;align-items:center"><input type="file" id="up-file" accept=".txt,.md,.csv,text/plain,text/markdown,text/csv"/><span class="sub">hoặc chọn file .txt / .md / .csv</span><span style="flex:1"></span><button class="btn primary" type="submit">Nạp vào bộ não</button></div>
          <p class="error" id="up-err"></p></form>` : `<div class="notice">Chỉ quản trị TAKI ONE được nạp tri thức.</div>`}</div></section>
      <section class="panel"><div class="panel-head"><div><h2>Đồng bộ từ các hệ</h2><div class="sub">Qua cầu nối, theo quyền tài khoản SSO</div></div>${d.canManage ? `<button class="btn primary" id="br-sync">${icon("refresh", 18)} Đồng bộ ngay</button>` : ""}</div>
        <div class="panel-body"><div class="approvals-list">${src("knowledge", "DNA đã xác nhận · hệ Tri thức", "DNA")}${src("crm", "Danh mục sản phẩm & giá · CRM", "sản phẩm")}</div><p class="sub" style="margin-top:10px">Chỉ tuyên bố DNA đã xác nhận và sản phẩm đang bán được nạp. Dữ liệu mô phỏng mang nhãn "mô phỏng" khi trợ lý trích dẫn.</p></div></section>
    </div>
    <section class="panel"><div class="panel-head"><div><h2>Tài liệu đã nạp tay</h2></div></div><div class="panel-body table-scroll"><table><thead><tr><th>Tiêu đề</th><th>Loại</th><th>Người nạp</th><th>Lúc</th><th></th></tr></thead><tbody>
      ${d.uploads.map((u) => `<tr><td><b>${esc(u.title)}</b><div class="sub">${esc(u.preview)}…</div></td><td>${u.kind === "product" ? "Sản phẩm" : u.kind === "sop" ? "Quy trình" : "DNA"}${u.unconfirmed ? ` <span class="chip warning">chưa chốt</span>` : ""}</td><td>${esc(u.by)}</td><td>${esc(new Date(u.at).toLocaleString("vi-VN"))}</td><td>${d.canManage ? `<button class="btn xs" data-arch="${esc(u.group)}">Gỡ</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="5"><div class="empty-box">Chưa nạp tay tài liệu nào.</div></td></tr>`}
    </tbody></table></div></section>
    <section class="panel"><div class="panel-head"><div><h2>Toàn bộ mục trong bộ não (${d.items.length})</h2><div class="sub">Trợ lý chọn tối đa 12 mục liên quan nhất cho mỗi câu hỏi</div></div></div><div class="panel-body table-scroll"><table><thead><tr><th>Mục</th><th>Loại</th><th>Nguồn</th></tr></thead><tbody>
      ${d.items.map((i) => `<tr><td><b>${esc(i.title)}</b><div class="sub">${esc(i.preview)}</div></td><td>${i.kind === "product" ? "Sản phẩm" : i.kind === "sop" ? "Quy trình" : "DNA"}${i.demo ? ` <span class="chip warning">mô phỏng</span>` : ""}${i.unconfirmed ? ` <span class="chip warning">chưa chốt</span>` : ""}</td><td class="sub">${esc(i.source)}</td></tr>`).join("") || `<tr><td colspan="3"><div class="empty-box">Bộ não đang trống. Bấm "Đồng bộ ngay" hoặc nạp tay.</div></td></tr>`}
    </tbody></table></div></section>`;
  bindGo(box);
  $("#br-sync")?.addEventListener("click", async () => {
    try { const r = (await api("/api/one/brain/sync", { method: "POST", body: "{}" })).data; toast(r.map((x) => `${modOf(x.id)?.short}: ${x.ok ? `${x.count} mục` : x.error}`).join(" · ")); viewBrain(el); }
    catch (e) { toast(e.body?.message ?? e.message); }
  });
  $("#up-file")?.addEventListener("change", async (e) => { const f = e.target.files?.[0]; if (!f) return; if (f.size > 200000) { $("#up-err").textContent = "File quá 200 KB, chia nhỏ trước khi nạp."; return; } $("#up-text").value = await f.text(); if (!$("#up-title").value) $("#up-title").value = f.name.replace(/\.[^.]+$/, ""); });
  $("#up-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try { const r = (await api("/api/one/brain/upload", { method: "POST", body: JSON.stringify({ kind: $("#up-kind").value, title: $("#up-title").value, text: $("#up-text").value, unconfirmed: $("#up-unconf").checked }) })).data; toast(`Đã nạp ${r.parts} đoạn vào bộ não`); viewBrain(el); }
    catch (err) { $("#up-err").textContent = err.body?.message ?? err.message; }
  });
  box.querySelectorAll("[data-arch]").forEach((b) => (b.onclick = async () => { if (!confirm("Gỡ tài liệu này khỏi bộ não? Trợ lý sẽ không dùng nữa (vẫn lưu lịch sử).")) return; await api("/api/one/brain/archive", { method: "POST", body: JSON.stringify({ group: b.dataset.arch }) }); viewBrain(el); }));
}

/* ---------- Vòng cải tiến: góp ý từ mọi trang con + bài học của trợ lý ---------- */
async function viewImprove(el) {
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Vòng cải tiến</h1><p>Góp ý từ mọi trang con của 10 hệ, xử lý tới khi kiểm xong; câu trả lời sai của trợ lý thành bài học sau khi duyệt.</p>
    <div class="tabbar"><a class="on" href="#/improve">${icon("refresh", 18)} Vòng cải tiến</a><a href="#/brain">${icon("book", 18)} Nguồn tri thức</a></div></div><div class="datepill">${icon("check", 20)} Góp ý → Xử lý → Kiểm → Học</div></div><div id="im"><div class="notice">Đang đọc…</div></div>`;
  const [F, B, A] = await Promise.all([api("/api/one/feedback").then((r) => r.data), api("/api/one/brain").then((r) => r.data), api("/api/one/ai/stats").then((r) => r.data)]);
  const box = $("#im"); if (!box) return;
  const S = F.stats, st = F.statuses;
  const modName = (id) => (id === "shell" ? "TAKI ONE" : modOf(id)?.short ?? id);
  const goPage = (x) => (x.module === "shell" ? x.path : `/app/${x.module}?p=${encodeURIComponent(x.path)}`);
  const k = (cls, ic, label, v, sub) => `<div class="kpi ${cls}">${tile(cls, ic)}<div class="kpi-body"><div class="kpi-label">${esc(label)}</div><div class="kpi-value num">${esc(String(v))}</div><div class="kpi-sub">${esc(sub)}</div></div></div>`;
  const card = (x) => `<div class="fbcard"><b>${esc(F.kinds[x.kind] ?? x.kind)}</b>${x.rating ? ` · ${"★".repeat(x.rating)}` : ""}<div>${esc(x.text || "(chỉ chấm điểm)")}</div>
    <div class="meta"><a class="go" data-go="${esc(goPage(x))}">${esc(modName(x.module))} ${esc(x.path)}</a> · ${esc(x.by)} · ${esc(new Date(x.at).toLocaleString("vi-VN"))}</div>
    ${x.history.length ? `<div class="meta">${esc(x.history.at(-1).by)}: ${esc(x.history.at(-1).note ?? st[x.history.at(-1).to])}</div>` : ""}
    ${F.canManage ? `<div class="acts">${({ new: [["doing", "Nhận xử lý"], ["wontfix", "Không xử lý"]], doing: [["done", "Đã xử lý"], ["wontfix", "Không xử lý"]], done: [["verified", "Kiểm xong, đóng vòng"], ["doing", "Mở lại"]], wontfix: [["new", "Mở lại"]] }[x.status] ?? []).map(([to, l]) => `<button class="btn xs" data-mv="${x.id}" data-to="${to}">${l}</button>`).join("")}</div>` : ""}</div>`;
  const cols = ["new", "doing", "done", "verified"];
  box.innerHTML = `<div class="kpis">${k("blue", "inbox", "Góp ý đã nhận", S.total, `${S.byStatus.new} mới · ${S.byStatus.doing} đang xử lý`)}${k("green", "check", "Đã đóng vòng", S.byStatus.verified, S.avgCloseDays === null ? "Chưa có góp ý đóng vòng" : `Trung bình ${S.avgCloseDays} ngày`)}${k("purple", "sparkles", "Điểm trang trung bình", S.avgRating ?? "Chưa có", "Thang 5 sao")}${k("cyan", "chart", "Trợ lý AI", `${A.up}👍 · ${A.down}👎`, `${A.total} câu hỏi · ${B.counts.lessonsPending} bài học chờ duyệt`)}</div>
    <section class="panel"><div class="panel-head"><div><h2>Bảng xử lý góp ý</h2><div class="sub">Nút "Góp ý trang này" ở cạnh phải mọi trang gửi vào đây, kèm đúng hệ và trang con</div></div></div>
      <div class="panel-body kanban-fb">${cols.map((c) => `<div class="col"><h4>${esc(st[c])} (${S.byStatus[c]})</h4>${F.items.filter((x) => x.status === c).slice(0, 30).map(card).join("") || `<div class="sub" style="padding:6px">Trống</div>`}</div>`).join("")}</div>
      ${S.byStatus.wontfix ? `<div class="panel-body"><details><summary>Không xử lý (${S.byStatus.wontfix})</summary>${F.items.filter((x) => x.status === "wontfix").map(card).join("")}</details></div>` : ""}</section>
    <div class="row r-2-1">
      <section class="panel"><div class="panel-head"><div><h2>Góp ý theo trang con</h2><div class="sub">Trang nhiều góp ý mở hoặc điểm thấp lên trước</div></div></div><div class="panel-body table-scroll"><table><thead><tr><th>Hệ · trang con</th><th style="text-align:right">Góp ý</th><th style="text-align:right">Đang mở</th><th style="text-align:right">Điểm TB</th></tr></thead><tbody>
        ${S.pages.map((g) => `<tr style="cursor:pointer" data-go="${esc(goPage(g))}"><td><b>${esc(modName(g.module))}</b> <span class="sub">${esc(g.path)}</span><div class="sub">${esc(g.title ?? "")}</div></td><td class="r">${g.n}</td><td class="r">${g.open}</td><td class="r">${g.avg ?? "—"}</td></tr>`).join("") || `<tr><td colspan="4"><div class="empty-box">Chưa có góp ý nào. Mở bất kỳ trang con nào và bấm "Góp ý trang này".</div></td></tr>`}
      </tbody></table></div></section>
      <section class="panel"><div class="panel-head"><div><h2>Bài học cho trợ lý</h2><div class="sub">Từ câu trả lời bị chấm 👎. Duyệt xong trợ lý dùng ngay.</div></div></div><div class="panel-body">
        ${B.lessons.map((l) => `<div class="fbcard"><b>${esc(l.question)}</b><div class="meta">Trợ lý đã trả lời: ${esc((l.answer ?? "").slice(0, 200))}</div>
          ${l.status === "pending" && F.canManage ? `<textarea data-cor="${l.id}" rows="2" style="width:100%;margin-top:6px;font:inherit;font-size:13px;border:1px solid #d6e2f5;border-radius:8px;padding:6px" placeholder="Câu trả lời đúng">${esc(l.correction ?? "")}</textarea><div class="acts"><button class="btn xs primary" data-ls="${l.id}" data-st="approved">Duyệt bài học</button><button class="btn xs" data-ls="${l.id}" data-st="rejected">Bỏ</button></div>`
            : `<div class="meta">${l.status === "approved" ? `Đúng: ${esc(l.correction)}` : l.status === "rejected" ? "Đã bỏ" : "Chờ quản trị duyệt"} · ${esc(l.by)}</div>`}</div>`).join("") || `<div class="empty-box">Chưa có bài học. Khi trợ lý trả lời sai, bấm 👎 và ghi câu đúng.</div>`}
      </div></section>
    </div>`;
  bindGo(box);
  box.querySelectorAll("[data-mv]").forEach((b) => (b.onclick = async () => {
    const need = ["done", "wontfix"].includes(b.dataset.to);
    const note = need ? prompt(b.dataset.to === "done" ? "Đã xử lý thế nào?" : "Lý do không xử lý?") : "";
    if (need && !note) return;
    try { await api("/api/one/feedback/move", { method: "POST", body: JSON.stringify({ id: b.dataset.mv, status: b.dataset.to, note }) }); viewImprove(el); } catch (e) { toast(e.body?.message ?? e.message); }
  }));
  box.querySelectorAll("[data-ls]").forEach((b) => (b.onclick = async () => {
    const cor = box.querySelector(`[data-cor="${b.dataset.ls}"]`)?.value ?? "";
    try { await api("/api/one/brain/lesson", { method: "POST", body: JSON.stringify({ id: b.dataset.ls, status: b.dataset.st, correction: cor }) }); viewImprove(el); } catch (e) { toast(e.body?.message ?? e.message); }
  }));
}


/* ---------- Người dùng (quản trị) ---------- */
async function viewUsers(el) {
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Người dùng TAKI ONE</h1><p>Mỗi người một tài khoản, một vai trò, và tài khoản riêng trong từng hệ để thấy đúng quyền của mình.</p>
    <div class="tabbar"><a class="on" href="#/users">${icon("users", 18)} Người dùng</a><a href="#/access">${icon("shield", 18)} Ma trận quyền</a><a href="#/me">${icon("person", 18)} Tài khoản của tôi</a></div></div></div><div id="us"><div class="notice">Đang đọc…</div></div>`;
  let d;
  try { d = (await api("/api/one/users")).data; } catch (e) { $("#us").innerHTML = `<div class="notice amber">${esc(e.body?.message ?? e.message)}</div>`; return; }
  const box = $("#us"); if (!box) return;
  const roleOpts = (cur) => Object.entries(d.roles).map(([k, l]) => `<option value="${k}" ${k === cur ? "selected" : ""}>${esc(l)}</option>`).join("");
  const mapRow = (u) => d.modules.map((m) => `<label style="display:grid;gap:2px;font-size:12px;color:#55667f">${esc(m.short)}<input data-map="${m.id}" value="${esc(u?.map?.[m.id] ?? "")}" placeholder="${esc(d.defaults[m.id] ?? "")}" style="border:1px solid #d6e2f5;border-radius:8px;padding:6px 8px;font:inherit;font-size:13px"/></label>`).join("");
  box.innerHTML = `<div class="row r-2-1">
    <section class="panel"><div class="panel-head"><div><h2>Danh sách (${d.users.length})</h2><div class="sub">Ô tài khoản để trống = dùng tài khoản demo mặc định của hệ đó</div></div></div><div class="panel-body table-scroll"><table><thead><tr><th>Người dùng</th><th>Vai trò</th><th>2 lớp</th><th>Trạng thái</th><th></th></tr></thead><tbody>
      ${d.users.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="sub">${esc(u.email)}${u.title ? " · " + esc(u.title) : ""}</div><div class="sub">${Object.keys(u.map).length ? `Tài khoản riêng ở ${Object.keys(u.map).length}/9 hệ` : "Dùng tài khoản demo mặc định"}</div></td><td>${esc(u.roleLabel)}</td><td>${u.twoFactor ? `<span class="chip success">Bật</span>` : `<span class="chip neutral">Tắt</span>`}</td><td>${u.status === "active" ? `<span class="chip success">Hoạt động</span>` : `<span class="chip danger">Đã khoá</span>`}</td><td><button class="btn xs" data-edit="${esc(u.email)}">Sửa</button></td></tr>`).join("")}
    </tbody></table></div></section>
    <section class="panel" id="us-form-box"><div class="panel-head"><div><h2>Thêm người dùng</h2><div class="sub">Hệ tạo mật khẩu tạm, người dùng đổi ở lần đăng nhập đầu</div></div></div><div class="panel-body">
      <form id="us-add" style="display:grid;gap:10px">
        <input name="name" placeholder="Họ tên" required style="border:1px solid #d6e2f5;border-radius:12px;padding:10px;font:inherit"/>
        <input name="email" type="email" placeholder="Email đăng nhập TAKI ONE" required style="border:1px solid #d6e2f5;border-radius:12px;padding:10px;font:inherit"/>
        <input name="title" placeholder="Chức danh (tuỳ chọn)" style="border:1px solid #d6e2f5;border-radius:12px;padding:10px;font:inherit"/>
        <select name="role" class="btn">${roleOpts("member")}</select>
        <details><summary class="sub" style="cursor:pointer">Tài khoản trong từng hệ (để thấy đúng quyền)</summary><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">${mapRow(null)}</div></details>
        <button class="btn primary" type="submit">Tạo người dùng</button><p class="error" id="us-err"></p><div id="us-out"></div>
      </form></div></section></div>`;
  const readMap = (root) => Object.fromEntries([...root.querySelectorAll("[data-map]")].map((i) => [i.dataset.map, i.value.trim()]).filter(([, v]) => v));
  $("#us-add").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const r = (await api("/api/one/users", { method: "POST", body: JSON.stringify({ name: f.get("name"), email: f.get("email"), title: f.get("title"), role: f.get("role"), map: readMap(e.target) }) })).data;
      $("#us-out").innerHTML = `<div class="notice">Đã tạo <b>${esc(r.user.email)}</b>. Mật khẩu tạm (chỉ hiện một lần, gửi riêng cho người dùng): <code style="user-select:all">${esc(r.tempPassword)}</code></div>`;
      e.target.reset();
      setTimeout(() => viewUsers(el), 30000);
    } catch (err) { $("#us-err").textContent = err.body?.message ?? err.message; }
  };
  box.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => {
    const u = d.users.find((x) => x.email === b.dataset.edit);
    $("#us-form-box").innerHTML = `<div class="panel-head"><div><h2>Sửa: ${esc(u.name)}</h2><div class="sub">${esc(u.email)}</div></div><button class="btn xs" id="us-back">Đóng</button></div><div class="panel-body"><form id="us-edit" style="display:grid;gap:10px">
      <input name="name" value="${esc(u.name)}" style="border:1px solid #d6e2f5;border-radius:12px;padding:10px;font:inherit"/>
      <input name="title" value="${esc(u.title ?? "")}" placeholder="Chức danh" style="border:1px solid #d6e2f5;border-radius:12px;padding:10px;font:inherit"/>
      <select name="role" class="btn">${roleOpts(u.role)}</select>
      <div class="sub">Tài khoản trong từng hệ (trống = demo mặc định)</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">${mapRow(u)}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary" type="submit">Lưu</button><button class="btn" type="button" id="us-reset">Đặt lại mật khẩu</button><button class="btn" type="button" id="us-toggle">${u.status === "active" ? "Khoá tài khoản" : "Mở khoá"}</button></div>
      <p class="error" id="us-err2"></p><div id="us-out2"></div></form></div>`;
    $("#us-back").onclick = () => viewUsers(el);
    const call = async (path, body) => { try { return (await api(path, { method: "POST", body: JSON.stringify({ email: u.email, ...body }) })).data; } catch (err) { $("#us-err2").textContent = err.body?.message ?? err.message; return null; } };
    $("#us-edit").onsubmit = async (e) => { e.preventDefault(); const f = new FormData(e.target); if (await call("/api/one/users/update", { name: f.get("name"), title: f.get("title"), role: f.get("role"), map: readMap(e.target) })) { toast("Đã lưu"); viewUsers(el); } };
    $("#us-toggle").onclick = async () => { if (await call("/api/one/users/update", { status: u.status === "active" ? "disabled" : "active" })) viewUsers(el); };
    $("#us-reset").onclick = async () => { if (!confirm("Đặt lại mật khẩu? Mật khẩu cũ và xác thực 2 lớp của người này sẽ bị xoá.")) return; const r = await call("/api/one/users/reset-password", {}); if (r) $("#us-out2").innerHTML = `<div class="notice">Mật khẩu tạm mới (chỉ hiện một lần): <code style="user-select:all">${esc(r.tempPassword)}</code></div>`; };
  }));
}

/* ---------- Tài khoản của tôi ---------- */
async function viewMe(el) {
  const me = (await api("/api/one/me")).data.user;
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Tài khoản của tôi</h1><p>${esc(me.name)} · ${esc(me.email)} · ${esc(me.roleLabel ?? me.role)}</p></div></div>
    <div class="row" style="grid-template-columns:1fr 1fr;margin-top:18px">
      <section class="panel"><div class="panel-head"><div><h2>Đổi mật khẩu</h2><div class="sub">Ít nhất 10 ký tự. Đổi xong các thiết bị khác bị đăng xuất.</div></div></div><div class="panel-body"><form id="pw" style="display:grid;gap:10px">
        <input name="oldPassword" type="password" autocomplete="current-password" placeholder="Mật khẩu hiện tại" required style="border:1px solid #d6e2f5;border-radius:12px;padding:10px;font:inherit"/>
        <input name="newPassword" type="password" autocomplete="new-password" minlength="10" placeholder="Mật khẩu mới" required style="border:1px solid #d6e2f5;border-radius:12px;padding:10px;font:inherit"/>
        <button class="btn primary">Đổi mật khẩu</button><p class="error" id="pw-err"></p></form></div></section>
      <section class="panel"><div class="panel-head"><div><h2>Xác thực 2 lớp</h2><div class="sub">Mã 6 số từ Google Authenticator, 1Password, Authy… khi đăng nhập</div></div><span class="chip ${me.twoFactor ? "success" : "neutral"}">${me.twoFactor ? "Đang bật" : "Đang tắt"}</span></div><div class="panel-body" id="tf"></div></section>
    </div>`;
  $("#pw").onsubmit = async (e) => { e.preventDefault(); const f = new FormData(e.target); try { await api("/api/one/me/password", { method: "POST", body: JSON.stringify({ oldPassword: f.get("oldPassword"), newPassword: f.get("newPassword") }) }); toast("Đã đổi mật khẩu"); e.target.reset(); } catch (err) { $("#pw-err").textContent = err.body?.message ?? err.message; } };
  const tf = $("#tf");
  const codeForm = (label, path) => `<form id="tf-form" style="display:flex;gap:8px;margin-top:10px"><input name="code" inputmode="numeric" maxlength="6" placeholder="Mã 6 số" required style="border:1px solid #d6e2f5;border-radius:12px;padding:10px;font:inherit;width:140px"/><button class="btn primary">${label}</button></form><p class="error" id="tf-err"></p>`;
  const bindCode = (path) => ($("#tf-form").onsubmit = async (e) => { e.preventDefault(); try { await api(path, { method: "POST", body: JSON.stringify({ code: new FormData(e.target).get("code") }) }); toast("Đã cập nhật xác thực 2 lớp"); viewMe(el); } catch (err) { $("#tf-err").textContent = err.body?.message ?? err.message; } });
  if (me.twoFactor) { tf.innerHTML = `<p>Đang bật. Muốn tắt, nhập mã hiện tại.</p>${codeForm("Tắt xác thực 2 lớp")}`; bindCode("/api/one/me/2fa/disable"); }
  else {
    tf.innerHTML = `<p>Đăng nhập một chạm sẽ tắt với tài khoản đã bật 2 lớp.</p><button class="btn primary" id="tf-start">Bật xác thực 2 lớp</button>`;
    $("#tf-start").onclick = async () => {
      const r = (await api("/api/one/me/2fa/setup", { method: "POST", body: "{}" })).data;
      tf.innerHTML = `<ol style="margin:0;padding-left:18px;line-height:1.7"><li>Mở ứng dụng xác thực, chọn "Nhập khoá thủ công".</li><li>Tên: <b>TAKI ONE</b>, khoá: <code style="user-select:all;word-break:break-all">${esc(r.secret)}</code> (loại theo thời gian).</li><li>Nhập mã 6 số ứng dụng hiện ra để xác nhận.</li></ol>${codeForm("Xác nhận và bật")}`;
      bindCode("/api/one/me/2fa/enable");
    };
  }
}


/* ---------- Liên thông 10 hệ (trạm sự kiện) ---------- */
async function viewEvents(el) {
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Liên thông 10 hệ</h1><p>Việc ở hệ này tự sinh việc ở hệ kia. TAKI ONE kéo sự kiện mỗi 30 giây, chuyển cho hệ đích, thử lại khi lỗi. Hệ đích tự kiểm quyền, không tạo trùng.</p>
    <div class="tabbar"><a class="on" href="#/events">${icon("share", 18)} Liên thông</a><a href="#/connections">${icon("database", 18)} Kết nối</a></div></div><div class="datepill"><button class="pill white" id="ev-run">${icon("refresh", 18)} Chạy ngay</button></div></div><div id="ev"><div class="notice">Đang đọc…</div></div>`;
  const paint = (d) => {
    const box = $("#ev"); if (!box) return;
    const tone = { ok: "success", retrying: "warning", failed: "danger", rejected: "danger", pending: "info" };
    const lbl = { ok: "Đã chuyển", retrying: "Đang thử lại", failed: "Lỗi", rejected: "Hệ đích từ chối", pending: "Đang chuyển" };
    box.innerHTML = `<section class="panel"><div class="panel-head"><div><h2>Các luồng liên thông</h2><div class="sub">${d.enabled ? `Đang bật · lần chạy gần nhất ${d.lastRun ? esc(new Date(d.lastRun).toLocaleString("vi-VN")) : "chưa chạy"}` : "Đang tắt (TAKI_ONE_EVENTS=0)"}</div></div></div><div class="panel-body approvals-list">
      ${d.routes.map((r) => { const n = d.deliveries.filter((x) => x.from === r.from && x.to === r.to && x.type === r.type); const err = d.sourceErrors[r.from]; return `<div class="aprow">${modTile(r.from)}<div class="txt"><strong>${esc(r.label)}</strong><small>${err ? `Nguồn ${esc(modOf(r.from)?.short)}: ${esc(err)}` : `${n.filter((x) => x.status === "ok").length} đã chuyển · ${n.filter((x) => x.status !== "ok").length} lỗi/đang thử`}</small></div>${modTile(r.to)}</div>`; }).join("")}
    </div></section>
    <section class="panel"><div class="panel-head"><div><h2>Nhật ký chuyển (${d.deliveries.length})</h2><div class="sub">Mới nhất trước</div></div></div><div class="panel-body table-scroll"><table><thead><tr><th>Sự kiện</th><th>Từ → tới</th><th>Lúc</th><th>Kết quả</th><th></th></tr></thead><tbody>
      ${d.deliveries.map((x) => `<tr><td><b>${esc(x.summary || x.type)}</b><div class="sub">${esc(x.type)} · ${esc(x.eventId)}</div></td><td>${esc(modOf(x.from)?.short)} → ${esc(modOf(x.to)?.short)}</td><td>${esc(new Date(x.at).toLocaleString("vi-VN"))}</td><td><span class="chip ${tone[x.status]}">${lbl[x.status]}</span><div class="sub">${esc(x.message ?? x.lastError ?? x.result ?? "")}</div></td><td>${x.path ? `<button class="btn xs" data-go="/app/${x.to}?p=${encodeURIComponent(x.path)}">Mở</button>` : ""}${x.status !== "ok" ? `<button class="btn xs" data-retry="${esc(x.eventId)}" data-to="${x.to}">Thử lại</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="5"><div class="empty-box">Chưa có sự kiện nào. Khi một cơ hội được chốt ở CRM hoặc một khoản thu được xác nhận ở Đơn hàng, nó sẽ hiện ở đây.</div></td></tr>`}
    </tbody></table></div></section>`;
    bindGo(box);
    box.querySelectorAll("[data-retry]").forEach((b) => (b.onclick = async () => { try { await api("/api/one/events/retry", { method: "POST", body: JSON.stringify({ eventId: b.dataset.retry, to: b.dataset.to }) }); viewEvents(el); } catch (e) { toast(e.body?.message ?? e.message); } }));
  };
  try { paint((await api("/api/one/events")).data); } catch (e) { $("#ev").innerHTML = `<div class="notice amber">${esc(e.body?.message ?? e.message)}</div>`; }
  $("#ev-run").onclick = async () => { try { paint((await api("/api/one/events/run", { method: "POST", body: "{}" })).data); toast("Đã chạy một lượt liên thông"); } catch (e) { toast(e.body?.message ?? e.message); } };
}


/* ---------- Thông báo Telegram ---------- */
async function viewNotify(el) {
  el.innerHTML = `<div class="hero"><div class="hero-main"><h1>Bản tin &amp; cảnh báo</h1><p>Bản tin CEO mỗi sáng và cảnh báo khi có việc mới bất thường, gửi qua Telegram. Số liệu thật từ 9 hệ.</p></div><div class="datepill" id="nt-state">…</div></div><div id="nt"><div class="notice">Đang đọc…</div></div>`;
  let d;
  try { d = (await api("/api/one/notify")).data; } catch (e) { $("#nt").innerHTML = `<div class="notice amber">${esc(e.body?.message ?? e.message)}</div>`; return; }
  const pv = (await api("/api/one/notify/preview")).data.text;
  $("#nt-state").innerHTML = d.configured ? `${icon("check", 20)} Telegram đã cấu hình` : `${icon("alert", 20)} Chưa cấu hình Telegram`;
  const AL = { overdue: "Công nợ mới quá hạn", approvals: "Việc chờ duyệt quá hạn tăng", ads: "Cảnh báo quảng cáo tăng", feedback: "Có góp ý mới", events: "Liên thông 10 hệ bị lỗi" };
  $("#nt").innerHTML = `<div class="row r-2-1">
    <section class="panel"><div class="panel-head"><div><h2>Xem trước bản tin hôm nay</h2><div class="sub">Đúng nội dung sẽ gửi</div></div>${d.configured ? `<button class="btn primary" id="nt-test">${icon("arrowRight", 18)} Gửi thử ngay</button>` : ""}</div>
      <div class="panel-body"><div style="white-space:pre-wrap;background:#f5f8fe;border-radius:14px;padding:14px;line-height:1.6;font-size:14px">${pv.replace(/<(?!\/?b>)[^>]*>/g, "")}</div></div></section>
    <section class="panel"><div class="panel-head"><div><h2>Cài đặt</h2></div></div><div class="panel-body" style="display:grid;gap:12px">
      ${d.configured ? "" : `<div class="notice amber">Mở file <code>.env</code> trong thư mục taki-one, điền <code>TELEGRAM_BOT_TOKEN</code> (lấy từ @BotFather) và <code>TELEGRAM_CHAT_ID</code> (mã cuộc trò chuyện nhận tin), rồi khởi động lại vỏ. Không dán token vào chat.</div>`}
      <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="nt-on" ${d.briefOn ? "checked" : ""}/> Gửi bản tin mỗi ngày lúc <input type="time" id="nt-at" value="${esc(d.briefAt)}" style="border:1px solid #d6e2f5;border-radius:8px;padding:4px 8px;font:inherit"/> (giờ Việt Nam)</label>
      <div class="sub">Cảnh báo (kiểm 15 phút một lần, chỉ báo cái mới):</div>
      ${Object.entries(AL).map(([k, l]) => `<label style="display:flex;gap:10px;align-items:center"><input type="checkbox" data-al="${k}" ${d.alerts[k] ? "checked" : ""}/> ${l}</label>`).join("")}
      <button class="btn primary" id="nt-save">Lưu cài đặt</button>
      <div class="sub">Đã gửi gần đây: ${d.log.length ? d.log.slice(0, 5).map((x) => `${esc(new Date(x.at).toLocaleString("vi-VN"))} ${x.ok ? "✓" : "✗"} ${esc(x.preview.slice(0, 60))}`).join("<br/>") : "chưa có"}</div>
    </div></section></div>`;
  $("#nt-save").onclick = async () => {
    const alerts = Object.fromEntries([...document.querySelectorAll("[data-al]")].map((c) => [c.dataset.al, c.checked]));
    try { await api("/api/one/notify/settings", { method: "POST", body: JSON.stringify({ briefOn: $("#nt-on").checked, briefAt: $("#nt-at").value, alerts }) }); toast("Đã lưu"); } catch (e) { toast(e.body?.message ?? e.message); }
  };
  $("#nt-test")?.addEventListener("click", async () => { try { await api("/api/one/notify/test", { method: "POST", body: "{}" }); toast("Đã gửi bản tin thử qua Telegram"); viewNotify(el); } catch (e) { toast(e.body?.message ?? e.message); } });
}

/* ---------- Định tuyến ---------- */
async function route() {
  if ($("#shell").hidden) return;
  renderNav();
  const el = $("#view");
  const [path, qs] = (location.hash.slice(1) || "/").split("?");
  const params = new URLSearchParams(qs ?? "");
  if (!path.startsWith("/app/")) { el.classList.remove("full"); setContext(null); document.title = "TAKI ONE · Enterprise OS"; }
  try {
    if (path === "/" || path === "") await viewOverview(el);
    else if (path === "/apps") await viewApps(el);
    else if (path === "/approvals") await viewApprovals(el);
    else if (path.startsWith("/app/")) await viewApp(el, path.slice(5), params.get("p"));
    else if (path === "/connections") await viewConnections(el);
    else if (path === "/finance") await viewFinance(el);
    else if (path === "/access") await viewAccess(el);
    else if (path === "/brain") await viewBrain(el);
    else if (path === "/improve") await viewImprove(el);
    else if (path === "/users") await viewUsers(el);
    else if (path === "/me") await viewMe(el);
    else if (path === "/events") await viewEvents(el);
    else if (path === "/notify") await viewNotify(el);
    else if (path === "/design") viewDesign(el);
    else el.innerHTML = `<div class="notice amber">Không có trang này.</div>`;
  } catch (e) {
    if (e.message !== "AUTH") el.innerHTML = `<div class="notice amber">Lỗi: ${esc(e.message)}</div>`;
  }
}
window.addEventListener("hashchange", route);

async function boot() {
  try {
    const me = await api("/api/one/me");
    state.me = me.data.user;
    state.accounts = me.data.accounts ?? {};
    state.modules = (await api("/api/one/modules")).data;
  } catch { return; }
  $("#login").hidden = true; $("#shell").hidden = false;
  $("#menu").innerHTML = icon("menu", 24);
  $(".search-ico").innerHTML = icon("search", 22);
  $("#bell").innerHTML = icon("bell", 24);
  $("#logout").innerHTML = icon("logout", 20);
  $("#me-name").textContent = state.me.name;
  $("#me-role").textContent = state.me.role === "owner" ? "CEO" : state.me.role;
  const initial = (state.me.name || "?").trim().split(/\s+/)[0][0]?.toUpperCase() ?? "?";
  $("#me-avatar").textContent = initial; $("#top-avatar").textContent = initial;
  $("#top-avatar").style.cursor = "pointer"; $("#top-avatar").title = "Tài khoản của tôi"; $("#top-avatar").onclick = () => (location.hash = "/me");
  if (state.me.roleLabel) $("#me-role").textContent = state.me.roleLabel;
  if (state.me.mustChangePassword) setTimeout(() => { toast("Bạn đang dùng mật khẩu tạm, hãy đổi mật khẩu."); location.hash = "/me"; }, 300);
  loadApprovals().catch(() => null);
  $("#fab-ai").innerHTML = icon("sparkles", 28); $("#ai-close").innerHTML = icon("x", 20); $("#ai-new").innerHTML = icon("refresh", 18);
  $("#fab-ai").hidden = false; $("#fab-fb").hidden = false;
  route();
}
boot();
