/**
 * Thông báo chủ động qua Telegram: bản tin CEO hằng ngày + cảnh báo khi có việc mới bất thường.
 * Cấu hình: TELEGRAM_BOT_TOKEN và TELEGRAM_CHAT_ID trong .env (Sếp tự dán, không gửi qua chat).
 * Không có cấu hình → vẫn xem trước được bản tin trong trang Thông báo, không gửi gì ra ngoài.
 */
import { join } from "node:path";
import { readJsonFile, writeJsonFile } from "./store.mjs";

const nf = new Intl.NumberFormat("vi-VN");
const vnd = (v) => (Number.isFinite(v) ? `${nf.format(Math.round(v))} đ` : "chưa có");
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const DEFAULTS = { briefAt: "07:00", briefOn: true, alerts: { overdue: true, approvals: true, ads: true, feedback: true, events: true } };

export function createNotifier({ dataDir, getContext }) {
  const FILE = join(dataDir, "notify.json");
  const load = () => { const s = readJsonFile(FILE, {}); return { ...DEFAULTS, ...s, alerts: { ...DEFAULTS.alerts, ...(s.alerts ?? {}) } }; };
  const save = (s) => writeJsonFile(FILE, s);
  const configured = () => Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);

  async function send(text) {
    if (!configured()) return { ok: false, error: "Chưa cấu hình TELEGRAM_BOT_TOKEN và TELEGRAM_CHAT_ID trong .env" };
    const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: text.slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true })
    }).catch((e) => ({ ok: false, status: 0, _e: e }));
    const st = load();
    st.log = [...(st.log ?? []), { at: new Date().toISOString(), ok: Boolean(res.ok), preview: text.replace(/<[^>]+>/g, "").slice(0, 160) }].slice(-100);
    save(st);
    return res.ok ? { ok: true } : { ok: false, error: res.status ? `Telegram trả HTTP ${res.status}` : "Không gọi được Telegram" };
  }

  /** Bản tin CEO: số thật từ 9 hệ, không thêm nhận định suy diễn. */
  async function composeBrief() {
    const { summaries, approvals, finance, feedback, today } = await getContext();
    const mo = (id, key) => summaries.find((s) => s.id === id && s.status === "connected")?.metrics.find((x) => x.key === key);
    const m = (id, key) => mo(id, key)?.value;
    const lb = (id, key, fallback) => mo(id, key)?.label ?? fallback;
    const lines = [`<b>☀️ Bản tin TAKI ONE · ${today}</b>`, ""];
    lines.push("<b>Tiền</b>");
    if (finance?.status === "connected") {
      lines.push(`• Đã thu ròng: ${vnd(finance.totals.collectedVnd)} / giá trị đơn ${vnd(finance.totals.obligationVnd)}`);
      lines.push(`• Công nợ phải thu: ${vnd(finance.totals.receivableVnd)}, quá hạn <b>${vnd(finance.totals.overdueVnd)}</b>`);
      const od = finance.receivables.filter((r) => r.tone === "danger").slice(0, 3);
      for (const r of od) lines.push(`   – ${esc(r.orderCode)} ${esc(r.customer ?? "")}: ${vnd(r.remainingVnd)} (${esc(r.status)})`);
    } else lines.push(`• Chưa đọc được số liệu tài chính`);
    lines.push("", "<b>Kinh doanh</b>");
    lines.push(`• ${lb("crm", "customers", "Khách hàng")}: ${m("crm", "customers") ?? "chưa có"} · ${lb("crm", "pipeline_value", "Pipeline đang mở")}: ${vnd(m("crm", "pipeline_value"))}`);
    lines.push(`• ${lb("crm", "won_value", "Doanh số đã chốt")}: ${vnd(m("crm", "won_value"))} · ${lb("crm", "open_leads", "Lead đang mở")}: ${m("crm", "open_leads") ?? "chưa có"}`);
    lines.push(`• ${lb("ads", "spend_30d", "Chi phí quảng cáo 30 ngày")}: ${vnd(m("ads", "spend_30d"))} · cảnh báo quảng cáo mở: ${m("ads", "open_alerts") ?? 0}`);
    lines.push("", "<b>Vận hành</b>");
    lines.push(`• Việc chờ duyệt: <b>${approvals?.total ?? "?"}</b>${approvals?.overdue ? `, quá hạn ${approvals.overdue}` : ""}`);
    lines.push(`• ${lb("workspace", "overdue_tasks", "Công việc quá hạn")} (Workspace): ${m("workspace", "overdue_tasks") ?? "chưa có"}`);
    if (feedback) lines.push(`• Góp ý đang mở: ${feedback.open}`);
    const down = summaries.filter((s) => s.status !== "connected").map((s) => s.id);
    lines.push("", down.length ? `⚠️ Chưa đọc được: ${down.join(", ")}` : "✅ 9/9 hệ đang kết nối");
    return lines.join("\n");
  }

  /** So ảnh chụp mới với lần trước, chỉ báo cái MỚI xuất hiện. */
  async function checkAlerts() {
    const st = load();
    const { summaries, approvals, finance } = await getContext();
    const snap = {
      overdue: finance?.status === "connected" ? finance.receivables.filter((r) => r.tone === "danger").map((r) => `${r.orderCode}|${r.installment}`) : null,
      approvalsOverdue: approvals?.overdue ?? null,
      adsAlerts: summaries.find((s) => s.id === "ads")?.metrics?.find((x) => x.key === "open_alerts")?.value ?? null
    };
    const prev = st.snapshot;
    const out = [];
    if (prev) {
      if (st.alerts.overdue && snap.overdue && prev.overdue) {
        const fresh = snap.overdue.filter((k) => !prev.overdue.includes(k));
        if (fresh.length) out.push(`🔴 <b>Công nợ mới quá hạn</b>: ${fresh.map((k) => esc(k.replace("|", " "))).join(", ")}`);
      }
      if (st.alerts.approvals && snap.approvalsOverdue > (prev.approvalsOverdue ?? 0)) out.push(`⏰ <b>Việc chờ duyệt quá hạn</b> tăng từ ${prev.approvalsOverdue ?? 0} lên ${snap.approvalsOverdue}`);
      if (st.alerts.ads && snap.adsAlerts > (prev.adsAlerts ?? 0)) out.push(`📣 <b>Cảnh báo quảng cáo</b> tăng từ ${prev.adsAlerts ?? 0} lên ${snap.adsAlerts}`);
    }
    st.snapshot = snap;
    save(st);
    for (const t of out) await send(t);
    return out;
  }

  async function onFeedback(fb) { if (load().alerts.feedback) await send(`💬 <b>Góp ý mới</b> (${esc(fb.module)} ${esc(fb.path)}) từ ${esc(fb.by)}${fb.rating ? ` · ${"★".repeat(fb.rating)}` : ""}\n${esc(fb.text).slice(0, 500)}`); }
  async function onEvent(d) { if (load().alerts.events && d.status !== "ok") await send(`⚠️ <b>Liên thông lỗi</b>: ${esc(d.label)}\n${esc(d.summary)} · ${esc(d.lastError ?? d.status)}`); }

  function settings() { const s = load(); return { configured: configured(), briefAt: s.briefAt, briefOn: s.briefOn, alerts: s.alerts, lastBrief: s.lastBrief ?? null, log: (s.log ?? []).slice().reverse().slice(0, 20) }; }
  function update(b) {
    const s = load();
    if (typeof b.briefAt === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(b.briefAt)) s.briefAt = b.briefAt;
    if (typeof b.briefOn === "boolean") s.briefOn = b.briefOn;
    if (b.alerts && typeof b.alerts === "object") for (const k of Object.keys(DEFAULTS.alerts)) if (typeof b.alerts[k] === "boolean") s.alerts[k] = b.alerts[k];
    save(s);
    return settings();
  }

  let timer = null;
  function start() {
    if (timer) return;
    let lastAlert = 0;
    timer = setInterval(async () => {
      try {
        const s = load();
        const now = new Date(Date.now() + 7 * 3600_000); // giờ Việt Nam
        const hhmm = now.toISOString().slice(11, 16), day = now.toISOString().slice(0, 10);
        if (s.briefOn && hhmm >= s.briefAt && s.lastBrief !== day && configured()) {
          const r = await send(await composeBrief());
          if (r.ok) { const t = load(); t.lastBrief = day; save(t); }
        }
        if (Date.now() - lastAlert > 15 * 60_000) { lastAlert = Date.now(); await checkAlerts(); }
      } catch {}
    }, 60_000);
    timer.unref?.();
  }
  return { send, composeBrief, checkAlerts, onFeedback, onEvent, settings, update, start, configured };
}
