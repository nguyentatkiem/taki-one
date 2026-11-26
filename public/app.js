/* TAKI ONE · giao diện vỏ. Định tuyến bằng hash: #/ , #/apps , #/app/<id>?p=/duong-dan , #/connections , #/design */
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ICONS = { users: "👥", cart: "🛒", handshake: "🤝", id: "🪪", layers: "🗂️", book: "📚", megaphone: "📣", search: "🔎", play: "🎬" };
const state = { me: null, modules: [], summaries: null, summaryAt: null, sso: {}, status: null, appPath: {}, accounts: {}, lastSub: {} };

async function api(path, opts = {}) {
  const res = await fetch(path, { credentials: "same-origin", headers: { "content-type": "application/json" }, ...opts });
  const body = await res.json().catch(() => null);
  if (res.status === 401 && path !== "/api/one/login") { showLogin(); throw new Error("AUTH"); }
  if (!res.ok) throw Object.assign(new Error(body?.message ?? body?.error ?? `HTTP ${res.status}`), { status: res.status, body });
  return body;
}
function toast(msg) { const t = $("#toast"); t.textContent = msg; clearTimeout(toast.t); toast.t = setTimeout(() => (t.textContent = ""), 4200); }

/* ---------- Định dạng số theo kiểu Việt Nam ---------- */
const nf = new Intl.NumberFormat("vi-VN");
function fmt(m) {
  if (m.unit === "percent") return `${nf.format(Math.round(m.value * 10) / 10)}%`;
  if (m.unit === "VND") {
    const v = m.value, a = Math.abs(v);
    if (a >= 1e9) return `${nf.format(Math.round(v / 1e7) / 100)} tỷ`;
    if (a >= 1e6) return `${nf.format(Math.round(v / 1e5) / 10)} triệu`;
    return `${nf.format(v)} đ`;
  }
  return nf.format(m.value);
}
const ago = (iso) => {
  if (!iso) return "không rõ";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 0 || s > 86400 * 365) return new Date(iso).toLocaleString("vi-VN");
  return s < 60 ? "vừa xong" : s < 3600 ? `${Math.round(s / 60)} phút trước` : s < 86400 ? `${Math.round(s / 3600)} giờ trước` : `${Math.round(s / 86400)} ngày trước`;
};

/* ---------- Đăng nhập ---------- */
function showLogin() { $("#shell").hidden = true; $("#login").hidden = false; }
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const btn = e.target.querySelector("button");
  btn.disabled = true; btn.textContent = "Đang đăng nhập vào 9 hệ thống…"; $("#login-error").textContent = "";
  try {
    const r = await api("/api/one/login", { method: "POST", body: JSON.stringify({ email: f.get("email"), password: f.get("password") }) });
    state.sso = Object.fromEntries(r.data.sso.map((s) => [s.id, s]));
    const ok = r.data.sso.filter((s) => s.ok).length;
    await boot();
    toast(`Đã đăng nhập một lần vào ${ok}/${r.data.sso.length} hệ thống`);
  } catch (err) {
    if (err.message !== "AUTH") $("#login-error").textContent = err.message;
  } finally { btn.disabled = false; btn.textContent = "Đăng nhập"; }
});
$("#logout").addEventListener("click", async () => {
  await api("/api/one/logout", { method: "POST", body: "{}" }).catch(() => null);
  state.summaries = null; state.sso = {};
  showLogin();
});

/* ---------- Khung ---------- */
function moduleStatus(id) {
  const s = state.summaries?.find((x) => x.id === id);
  if (!s) return "";
  return s.status === "connected" ? "ok" : s.status === "offline" ? "err" : "wait";
}
function currentApp() {
  const m = (location.hash.slice(1) || "/").match(/^\/app\/([a-z]+)/);
  return m ? m[1] : null;
}
/** Mục menu khớp đường dẫn hiện tại của app: tiền tố dài nhất thắng. */
function activeSubPath(id) {
  const cur = (state.appPath[id] ?? "").split("?")[0];
  let best = null;
  for (const g of state.summaries?.find((x) => x.id === id)?.nav ?? [])
    for (const i of g.items) {
      const p = i.path.split("?")[0];
      if ((cur === p || cur.startsWith(p.endsWith("/") ? p : p + "/")) && (!best || p.length > best.length)) best = p;
    }
  // Trang chi tiết không có trong menu: giữ mục vừa mở trước đó
  if (best) state.lastSub[id] = best;
  return best ?? state.lastSub[id] ?? null;
}
function renderNav() {
  const route = location.hash.slice(1) || "/";
  const appId = currentApp();
  const link = (href, ico, label, dot = "", active = route === href) => `<a href="#${href}" class="${active ? "active" : ""}"><span class="ico">${ico}</span>${esc(label)}${dot ? `<i class="dot ${dot}"></i>` : ""}</a>`;
  const subNav = (m) => {
    const nav = state.summaries?.find((x) => x.id === m.id)?.nav ?? [];
    if (!nav.length) return "";
    const act = activeSubPath(m.id);
    return `<div class="subnav">${nav.map((g) => (g.group ? `<h5>${esc(g.group)}</h5>` : "") + g.items.map((i) => `<a href="#/app/${m.id}?p=${encodeURIComponent(i.path)}" class="${i.path.split("?")[0] === act ? "active" : ""}">${esc(i.label)}</a>`).join("")).join("")}</div>`;
  };
  const groups = [...new Set(state.modules.map((m) => m.group))];
  $("#nav").innerHTML =
    `<h4>Điều hành</h4>${link("/", "🏠", "Tổng quan CEO")}${link("/apps", "▦", "Hệ sinh thái ứng dụng")}` +
    groups.map((g) => `<h4>${esc(g)}</h4>` + state.modules.filter((m) => m.group === g).map((m) => link(`/app/${m.id}`, ICONS[m.icon] ?? "•", m.short, moduleStatus(m.id), appId === m.id).replace('<a ', `<a data-mod="${m.id}" `) + (appId === m.id ? subNav(m) : "")).join("")).join("") +
    `<h4>Hệ thống</h4>${link("/connections", "🔗", "Trung tâm kết nối")}${link("/design", "🧭", "Thiết kế 60 màn")}`;
  $("#nav .subnav a.active")?.scrollIntoView({ block: "nearest" });
}
$("#menu").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
$("#nav").addEventListener("click", () => $("#sidebar").classList.remove("open"));

async function loadSummaries(force = false) {
  if (state.summaries && !force && Date.now() - state.summaryAt < 15000) return state.summaries;
  const r = await api("/api/one/summary");
  state.summaries = r.data; state.summaryAt = Date.now();
  const n = r.data.filter((s) => s.status === "connected").length;
  const b = $("#live-badge");
  b.textContent = `Dữ liệu thật · ${n}/9 nguồn`;
  b.className = `badge ${n === 9 ? "green" : n ? "amber" : "red"}`;
  renderNav();
  return r.data;
}

/* ---------- Màn: Tổng quan CEO ---------- */
const HEADLINES = [["orders", "net_collected_vnd"], ["crm", "pipeline_value"], ["people", "active_employees"], ["workspace", "overdue_tasks"]];
function metricOf(id, key) {
  const s = state.summaries?.find((x) => x.id === id);
  return s?.status === "connected" ? s.metrics.find((m) => m.key === key) ?? s.metrics[0] : null;
}
function modName(id) { return state.modules.find((m) => m.id === id)?.short ?? id; }

async function viewOverview(el) {
  el.innerHTML = `<div class="hero"><div><div class="eyebrow">A01 · CEO Command Center</div><h1>Toàn cảnh doanh nghiệp</h1><p>Số liệu đọc trực tiếp từ database của 9 hệ thống qua cầu nối TAKI ONE. Nguồn nào mất kết nối sẽ báo lỗi, không thay bằng số minh hoạ.</p></div><button id="refresh">↻ Làm mới</button></div><div id="ov">Đang tải số liệu 9 nguồn…</div>`;
  $("#refresh").onclick = () => viewOverview(el).then(() => loadSummaries(true)).then(() => paintOverview());
  await loadSummaries();
  paintOverview();
}
function paintOverview() {
  const box = $("#ov");
  if (!box) return;
  const S = state.summaries ?? [];
  const tiles = HEADLINES.map(([id, key]) => {
    const m = metricOf(id, key);
    const s = S.find((x) => x.id === id);
    return m
      ? `<div class="stat"><div class="label">${ICONS[state.modules.find((x) => x.id === id)?.icon] ?? ""} ${esc(m.label)}</div><strong>${esc(fmt(m))}</strong><small>Nguồn: ${esc(modName(id))} · ${esc(ago(s.updatedAt))}</small></div>`
      : `<div class="stat empty"><div class="label">${esc(modName(id))}</div><strong>Chưa có dữ liệu</strong><small>${esc(s?.error ?? "Đang kiểm tra")}</small></div>`;
  }).join("");
  const rows = S.map((s) => {
    const m = state.modules.find((x) => x.id === s.id);
    const badge = s.status === "connected" ? `<span class="badge green">Đã kết nối</span>` : s.status === "offline" ? `<span class="badge red">Ngoại tuyến</span>` : `<span class="badge amber">${s.status === "not_configured" ? "Chưa bật cầu nối" : "Lỗi"}</span>`;
    const cells = s.status === "connected" ? s.metrics.slice(0, 4).map((x) => `<div><b>${esc(fmt(x))}</b><span>${esc(x.label)}</span></div>`).join("") : `<div style="grid-column:1/-1"><span>${esc(s.error)}</span></div>`;
    return `<article class="mod-card"><header><div class="app-icon">${ICONS[m?.icon] ?? "•"}</div><div><h3>${esc(m?.name)}</h3><div class="sub">${esc(s.tenantName ?? m?.desc ?? "")}</div></div></header><div class="metrics">${cells}</div><footer>${badge}<button data-open="${s.id}">Mở ứng dụng →</button></footer></article>`;
  }).join("");
  const connected = S.filter((s) => s.status === "connected");
  const newest = connected.map((s) => s.updatedAt).filter(Boolean).sort().pop();
  box.innerHTML = `<div class="stats">${tiles}</div>
    <section class="panel"><div class="panel-head"><div><h2>Hiệu suất liên module</h2><div class="sub">Mỗi thẻ là số thật của doanh nghiệp đang đăng nhập trong hệ thống đó. Không cộng chéo các chỉ số giữa hệ thống.</div></div></div><div class="panel-body"><div class="mod-grid">${rows}</div></div></section>
    <section class="panel"><div class="panel-head"><div><h2>Tất cả chỉ số</h2><div class="sub">Bảng đầy đủ từ /api/taki/v1/summary của từng hệ thống.</div></div></div><div class="table-scroll"><table><thead><tr><th>Hệ thống</th><th>Chỉ số</th><th style="text-align:right">Giá trị</th><th>Cập nhật</th></tr></thead><tbody>${connected.flatMap((s) => s.metrics.map((x, i) => `<tr><td>${i ? "" : esc(modName(s.id))}</td><td>${esc(x.label)}</td><td class="num">${esc(fmt(x))}</td><td>${i ? "" : esc(ago(s.updatedAt))}</td></tr>`)).join("")}</tbody></table></div></section>
    <div class="datafoot"><span>Nguồn đã kết nối: <b>${connected.length}/9</b></span><span>Mới nhất: <b>${esc(ago(newest))}</b></span><span>Bộ đệm gateway: <b>15 giây</b></span><span>Hợp đồng: <b>docs/BRIDGE_CONTRACT.md</b></span></div>`;
  box.querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => (location.hash = `/app/${b.dataset.open}`)));
}

/* ---------- Màn: Hệ sinh thái ---------- */
async function viewApps(el) {
  await loadSummaries();
  el.innerHTML = `<div class="hero"><div><div class="eyebrow">B01 · Hệ sinh thái</div><h1>9 ứng dụng, một lần đăng nhập</h1><p>Mỗi ứng dụng giữ nguyên database, phân quyền và nghiệp vụ riêng trong <code style="color:#123">systems/</code>; TAKI ONE mở chúng trong cùng một khung làm việc.</p></div></div>
  <div class="mod-grid" style="margin-top:18px">${state.modules.map((m) => {
    const s = state.summaries?.find((x) => x.id === m.id);
    const links = (s?.links ?? []).slice(0, 4).map((l) => `<a href="#/app/${m.id}?p=${encodeURIComponent(l.path)}">${esc(l.label)}</a>`).join(" · ");
    return `<article class="mod-card"><header><div class="app-icon">${ICONS[m.icon]}</div><div><h3>${esc(m.name)}</h3><div class="sub">${esc(m.desc)}</div></div></header><div class="sub">${links || "Chưa đọc được danh sách trang"}</div><div class="sub">Repo gốc: ${esc(m.repo)} · web :${m.webPort} · api :${m.apiPort}</div><footer><button data-open="${m.id}">Mở ứng dụng →</button></footer></article>`;
  }).join("")}</div>`;
  el.querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => (location.hash = `/app/${b.dataset.open}`)));
}

/* ---------- Màn: Ứng dụng nhúng (chế độ nhúng: app chỉ vẽ nội dung, menu duy nhất là của TAKI ONE) ---------- */
function setContext(m) {
  const ctx = $("#ctx");
  if (!m) { ctx.innerHTML = ""; return; }
  const acc = state.accounts[m.id];
  ctx.innerHTML = `<span class="ctx-app">${ICONS[m.icon]} ${esc(m.short)}</span>${acc ? `<span class="ctx-acc" title="Tài khoản đang dùng trong ${esc(m.short)}">${esc(acc)}</span>` : ""}
    <button id="resso" title="Xin lại phiên đăng nhập một lần cho ${esc(m.short)}">↻</button><button id="newtab" title="Mở ${esc(m.short)} ở tab riêng">↗</button>`;
  $("#newtab").onclick = () => window.open(`${m.webUrl}${state.appPath[m.id] ?? "/"}`, "_blank", "noopener");
  $("#resso").onclick = async () => {
    try { await api(`/api/one/sso/${m.id}`, { method: "POST", body: "{}" }); const f = $("#frame"); if (f) f.src = f.src; toast(`Đã đăng nhập lại ${m.short}`); }
    catch (e) { toast(`Không đăng nhập được ${m.short}: ${e.body?.data?.error ?? e.message}`); }
  };
}
async function viewApp(el, id, sub) {
  const m = state.modules.find((x) => x.id === id);
  if (!m) { el.innerHTML = `<div class="notice amber">Không có ứng dụng "${esc(id)}".</div>`; return; }
  await loadSummaries().catch(() => null);
  const s = state.summaries?.find((x) => x.id === id);
  const first = s?.nav?.[0]?.items?.[0]?.path ?? s?.links?.[0]?.path ?? "/";
  const path = sub && sub.startsWith("/") && !sub.startsWith("//") ? sub : state.appPath[id] ?? first;
  const src = `${m.webUrl}${path}`;
  el.classList.add("full");
  setContext(m);
  const existing = $("#frame");
  if (existing && existing.dataset.app === id) {
    // Cùng app: chỉ đổi trang khi đường dẫn khác trang app đang hiện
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
/** App nhúng báo đường dẫn mỗi lần đổi trang: cập nhật địa chỉ và menu, không tải lại khung. */
window.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || d.type !== "taki-one:route" || typeof d.path !== "string" || !d.path.startsWith("/")) return;
  const m = state.modules.find((x) => x.id === d.app);
  if (!m || new URL(m.webUrl).origin !== e.origin) return;
  state.appPath[m.id] = d.path.slice(0, 500);
  if (currentApp() === m.id) {
    history.replaceState(null, "", `#/app/${m.id}?p=${encodeURIComponent(state.appPath[m.id])}`);
    document.title = `${typeof d.title === "string" && d.title ? d.title.slice(0, 80) : m.short} · TAKI ONE`;
    renderNav();
  }
});

/* ---------- Màn: Trung tâm kết nối ---------- */
async function viewConnections(el) {
  el.innerHTML = `<div class="hero"><div><div class="eyebrow">L01 · Trung tâm kết nối</div><h1>Sức khoẻ 9 hệ thống</h1><p>Kiểm tra trực tiếp cổng web, cổng API, phiên đăng nhập một lần và hợp đồng số liệu của từng hệ thống.</p></div><button id="recheck">↻ Kiểm tra lại</button></div><div id="conn" style="margin-top:18px">Đang kiểm tra…</div>`;
  $("#recheck").onclick = () => viewConnections(el);
  const [st, sum, me] = await Promise.all([api("/api/one/status"), loadSummaries(true), api("/api/one/me")]);
  const up = (x) => (x.up ? `<span class="badge green">Chạy · ${x.ms}ms</span>` : `<span class="badge red">${esc(x.error ?? `HTTP ${x.status}`)}</span>`);
  $("#conn").innerHTML = `<section class="panel"><div class="table-scroll"><table><thead><tr><th>Hệ thống</th><th>Web</th><th>API</th><th>Số liệu</th><th>Tài khoản trong app</th><th>Đăng nhập một lần</th></tr></thead><tbody>${state.modules.map((m) => {
    const h = st.data.find((x) => x.id === m.id), s = sum.find((x) => x.id === m.id), sso = state.sso[m.id];
    const sb = s.status === "connected" ? `<span class="badge green">Đúng hợp đồng · ${s.metrics.length} chỉ số</span>` : `<span class="badge ${s.status === "offline" ? "red" : "amber"}">${esc(s.error)}</span>`;
    const ssoCell = sso ? (sso.ok ? `<span class="badge green">Đã cấp phiên</span>` : `<span class="badge red">${esc(sso.error)}</span>`) : `<span class="badge">Chưa thử trong lần tải này</span>`;
    return `<tr><td><b>${esc(m.short)}</b><div class="sub">${esc(m.repo)}</div></td><td>${up(h.web)}<div class="sub">:${m.webPort}</div></td><td>${up(h.api)}<div class="sub">:${m.apiPort}</div></td><td>${sb}</td><td><code>${esc(me.data.accounts[m.id] ?? "chưa gán")}</code></td><td>${ssoCell} <button data-sso="${m.id}" style="min-height:34px;padding:5px 10px;font-size:12px">Thử lại</button></td></tr>`;
  }).join("")}</tbody></table></div></section>
  <div class="notice">Mức kết nối hiện tại: <b>Mức 2</b> (đọc số liệu thật qua adapter) và <b>Mức 3 một phần</b> (đăng nhập một lần bằng assertion ký HMAC, quyền vẫn do từng hệ thống kiểm). Chưa có luồng nghiệp vụ ghi xuyên hệ thống (outbox/sự kiện): xem docs/ROADMAP.md.</div>`;
  $("#conn").querySelectorAll("[data-sso]").forEach((b) => (b.onclick = async () => {
    const id = b.dataset.sso;
    try { const r = await api(`/api/one/sso/${id}`, { method: "POST", body: "{}" }); state.sso[id] = r.data; }
    catch (e) { state.sso[id] = e.body?.data ?? { ok: false, error: e.message }; }
    viewConnections(el);
  }));
}

function viewDesign(el) {
  el.innerHTML = `<div class="app-bar"><h1>Atlas thiết kế 60 màn hình</h1><span class="spacer"></span><button onclick="window.open('/design/TAKI_ONE_60_MAN_HINH.html','_blank','noopener')">Mở tab riêng ↗</button></div>
  <div class="notice amber">Đây là thiết kế mục tiêu, số liệu trong atlas là minh hoạ. Màn đã chạy thật nằm ở Tổng quan CEO, Hệ sinh thái, Trung tâm kết nối và giao diện của 9 ứng dụng.</div>
  <div class="frame-wrap"><iframe title="Atlas" src="/design/TAKI_ONE_60_MAN_HINH.html"></iframe></div>`;
}

/* ---------- Bảng lệnh ⌘K ---------- */
function paletteItems() {
  const items = [{ label: "Tổng quan CEO", hint: "Điều hành", go: "/" }, { label: "Hệ sinh thái ứng dụng", hint: "Điều hành", go: "/apps" }, { label: "Trung tâm kết nối", hint: "Hệ thống", go: "/connections" }, { label: "Thiết kế 60 màn", hint: "Hệ thống", go: "/design" }];
  for (const m of state.modules) {
    items.push({ label: m.name, hint: "Ứng dụng", go: `/app/${m.id}` });
    const sm = state.summaries?.find((x) => x.id === m.id);
    const seen = new Set();
    for (const l of [...(sm?.nav ?? []).flatMap((g) => g.items.map((i) => ({ ...i, group: g.group }))), ...(sm?.links ?? [])]) {
      if (seen.has(l.path)) continue;
      seen.add(l.path);
      items.push({ label: `${m.short} › ${l.group ? `${l.group} › ` : ""}${l.label}`, hint: l.path, go: `/app/${m.id}?p=${encodeURIComponent(l.path)}` });
    }
    for (const x of state.summaries?.find((s) => s.id === m.id && s.status === "connected")?.metrics ?? []) items.push({ label: `${x.label}: ${fmt(x)}`, hint: m.short, go: `/app/${m.id}` });
  }
  return items;
}
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase();
function openPalette() {
  const dlg = $("#palette"), input = $("#palette-input"), list = $("#palette-list");
  let sel = 0, shown = [];
  const draw = () => {
    const q = norm(input.value.trim());
    shown = paletteItems().filter((i) => !q || norm(i.label + " " + i.hint).includes(q)).slice(0, 30);
    sel = Math.min(sel, Math.max(shown.length - 1, 0));
    list.innerHTML = shown.map((i, k) => `<li><button data-k="${k}" class="${k === sel ? "sel" : ""}">${esc(i.label)}<small>${esc(i.hint)}</small></button></li>`).join("") || `<li class="sub" style="padding:14px">Không tìm thấy</li>`;
  };
  const go = (i) => { if (!i) return; dlg.close(); location.hash = i.go; };
  input.value = ""; draw(); dlg.showModal(); input.focus();
  input.oninput = () => { sel = 0; draw(); };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown") { sel = Math.min(sel + 1, shown.length - 1); draw(); e.preventDefault(); }
    if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    if (e.key === "Enter") go(shown[sel]);
  };
  list.onclick = (e) => { const b = e.target.closest("[data-k]"); if (b) go(shown[Number(b.dataset.k)]); };
}
$("#search-open").addEventListener("click", openPalette);
document.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !$("#shell").hidden) { e.preventDefault(); openPalette(); } });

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
    else if (path.startsWith("/app/")) await viewApp(el, path.slice(5), params.get("p"));
    else if (path === "/connections") await viewConnections(el);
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
  $("#me-name").textContent = state.me.name;
  $("#me-email").textContent = state.me.email;
  $("#me-avatar").textContent = (state.me.name || "?").trim().split(/\s+/).pop()[0]?.toUpperCase() ?? "?";
  route();
}
boot();
