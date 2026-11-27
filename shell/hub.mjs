/**
 * Trạm liên thông 9 hệ (BRIDGE_CONTRACT mục 10). Cứ 30 giây kéo sự kiện mới từ hệ nguồn và chuyển cho hệ đích.
 * Mỗi lượt chuyển được ghi nhật ký; lỗi thì thử lại theo nhịp giãn dần (tối đa 8 lần). Hệ đích xử lý idempotent theo mã sự kiện.
 */
import { createHmac } from "node:crypto";
import { join } from "node:path";
import { readJsonFile, writeJsonFile } from "./store.mjs";

export const ROUTES = [
  { from: "crm", type: "opportunity.won", to: "orders", label: "CRM chốt cơ hội → Đơn hàng tạo đơn nháp" },
  { from: "orders", type: "payment.confirmed", to: "crm", label: "Đơn hàng xác nhận thu tiền → CRM ghi nhận thanh toán" },
  { from: "orders", type: "order.confirmed", to: "partners", label: "Đơn hàng xác nhận đơn có mã giới thiệu → Đối tác ghi nhận hoa hồng" }
];
const BACKOFF = [0, 30, 60, 120, 300, 600, 1800, 3600]; // giây

export function createHub({ dataDir, secret, modules, callApp, emailFor, onDelivered }) {
  const FILE = join(dataDir, "events.json");
  const load = () => readJsonFile(FILE, { cursors: {}, deliveries: [], lastRun: null, sourceErrors: {} });
  const save = (s) => { s.deliveries = s.deliveries.slice(-1000); writeJsonFile(FILE, s); };
  const tok = (kind, id) => createHmac("sha256", secret).update(`${kind}:${id}`).digest("hex");
  const mod = (id) => modules.find((m) => m.id === id);
  let busy = false;

  async function deliver(st, d, event) {
    const m = mod(d.to), email = emailFor(d.to);
    d.attempts++; d.at = new Date().toISOString();
    const r = await callApp(m.apiPort, { method: "POST", path: "/api/taki/v1/inbox", headers: { authorization: `Bearer ${tok("inbox", d.to)}`, ...(email ? { "x-taki-one-email": email } : {}) }, body: { event: { ...event, source: d.from } }, timeoutMs: 10_000 });
    if (r.status === 200 && r.body?.ok !== false) {
      Object.assign(d, { status: "ok", result: r.body?.result ?? "ok", message: r.body?.message ?? null, path: typeof r.body?.path === "string" ? r.body.path : null, lastError: null, nextAt: null });
      onDelivered?.(d);
    } else if (r.status === 422) {
      Object.assign(d, { status: "rejected", lastError: r.body?.message ?? "Hệ đích từ chối", nextAt: null });
      onDelivered?.(d);
    } else {
      const wait = BACKOFF[Math.min(d.attempts, BACKOFF.length - 1)];
      Object.assign(d, { status: d.attempts >= 8 ? "failed" : "retrying", lastError: r.status === 0 ? `Ngoại tuyến: ${r.error ?? ""}` : r.status === 404 ? "Hệ đích chưa có API nhận sự kiện" : `HTTP ${r.status}`, nextAt: d.attempts >= 8 ? null : new Date(Date.now() + wait * 1000).toISOString() });
      if (d.status === "failed") onDelivered?.(d);
    }
  }

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const st = load();
      for (const from of [...new Set(ROUTES.map((r) => r.from))]) {
        const m = mod(from), email = emailFor(from);
        const q = st.cursors[from] ? `?after=${encodeURIComponent(st.cursors[from])}&limit=50` : "?limit=50";
        const r = await callApp(m.apiPort, { path: `/api/taki/v1/events${q}`, headers: { authorization: `Bearer ${tok("events", from)}`, ...(email ? { "x-taki-one-email": email } : {}) }, timeoutMs: 8000 });
        if (r.status !== 200 || !Array.isArray(r.body?.events)) { st.sourceErrors[from] = r.status === 404 ? "Hệ chưa có API sự kiện" : r.status === 0 ? "Ngoại tuyến" : `HTTP ${r.status}`; continue; }
        delete st.sourceErrors[from];
        for (const ev of r.body.events.slice(0, 50)) {
          if (!ev || typeof ev.id !== "string" || typeof ev.type !== "string") continue;
          for (const route of ROUTES.filter((x) => x.from === from && x.type === ev.type)) {
            if (st.deliveries.some((d) => d.eventId === ev.id && d.to === route.to)) continue;
            const d = { eventId: ev.id, type: ev.type, from, to: route.to, label: route.label, occurredAt: ev.occurredAt ?? null, summary: summarize(ev), status: "pending", attempts: 0, event: ev };
            st.deliveries.push(d);
            await deliver(st, d, ev);
          }
        }
        if (typeof r.body.cursor === "string") st.cursors[from] = r.body.cursor;
      }
      // Thử lại các lượt lỗi đã tới hạn
      for (const d of st.deliveries.filter((x) => x.status === "retrying" && Date.parse(x.nextAt) <= Date.now())) await deliver(st, d, d.event);
      st.lastRun = new Date().toISOString();
      save(st);
    } finally { busy = false; }
  }

  function summarize(ev) {
    const x = ev.data ?? {};
    const money = (v) => (Number.isFinite(v) ? `${new Intl.NumberFormat("vi-VN").format(v)} đ` : "");
    if (ev.type === "opportunity.won") return `${x.code ?? ""} ${x.customer?.name ?? ""} ${money(x.amountVnd)}`.trim();
    if (ev.type === "payment.confirmed") return `${x.code ?? ""} ${x.orderCode ?? ""} ${money(x.amountVnd)}`.trim();
    if (ev.type === "order.confirmed") return `${x.code ?? ""} ${x.customer?.name ?? ""} ${x.partnerRef ? `mã giới thiệu ${x.partnerRef}` : "không có mã giới thiệu"}`.trim();
    return ev.type;
  }

  function status() {
    const st = load();
    return { enabled: process.env.TAKI_ONE_EVENTS !== "0", lastRun: st.lastRun, routes: ROUTES, sourceErrors: st.sourceErrors, cursors: Object.keys(st.cursors), deliveries: st.deliveries.slice(-200).reverse().map(({ event, ...d }) => d) };
  }
  async function retry(eventId, to) {
    const st = load();
    const d = st.deliveries.find((x) => x.eventId === eventId && x.to === to);
    if (!d) throw Object.assign(new Error("Không thấy lượt chuyển"), { status: 404 });
    if (d.status === "ok") return d;
    d.attempts = 0;
    await deliver(st, d, d.event);
    save(st);
    const { event, ...out } = d;
    return out;
  }
  let timer = null;
  function start(ms = 30_000) { if (process.env.TAKI_ONE_EVENTS === "0" || timer) return; timer = setInterval(() => tick().catch(() => {}), ms); timer.unref?.(); setTimeout(() => tick().catch(() => {}), 5000).unref?.(); }
  return { tick, status, retry, start };
}
