/**
 * Bộ não của trợ lý TAKI ONE: DNA doanh nghiệp + sản phẩm (đồng bộ từ hệ Tri thức, CRM qua cầu nối mục 8, hoặc Sếp nạp tay),
 * bài học đã duyệt từ vòng góp ý, và số liệu sống của 9 hệ. Trợ lý chỉ được trả lời từ các nguồn này.
 */
import { join } from "node:path";
import { createHmac } from "node:crypto";
import { newId, rank, readJsonFile, writeJsonFile } from "./store.mjs";
import { createHash } from "node:crypto";
import { complete, completeStream, engineName } from "./ai.mjs";

const BRAIN_SOURCES = ["knowledge", "crm"]; // hệ có GET /api/taki/v1/brain

export function createBrain({ dataDir, secret, modules, callApp, appEmailFor }) {
  const FILE = join(dataDir, "brain.json");
  const LOG = join(dataDir, "ai-log.json");
  const load = () => readJsonFile(FILE, { sources: {}, uploads: [], lessons: [] });
  const save = (b) => writeJsonFile(FILE, b);

  function brainToken(id) { return createHmac("sha256", secret).update(`brain:${id}`).digest("hex"); }

  async function sync(user) {
    const b = load();
    const report = [];
    for (const id of BRAIN_SOURCES) {
      const m = modules.find((x) => x.id === id);
      const email = appEmailFor(user, id);
      const r = await callApp(m.apiPort, { path: "/api/taki/v1/brain", headers: { authorization: `Bearer ${brainToken(id)}`, ...(email ? { "x-taki-one-email": email } : {}) }, timeoutMs: 8000 });
      if (r.status !== 200 || !Array.isArray(r.body?.items)) {
        report.push({ id, ok: false, error: r.status === 0 ? "Ngoại tuyến" : r.status === 404 ? "Hệ chưa có API tri thức" : r.status === 403 ? `Tài khoản ${email} không có quyền đọc` : `HTTP ${r.status}` });
        continue;
      }
      const items = r.body.items.slice(0, 300).flatMap((it) => {
        if (!it || typeof it.title !== "string" || typeof it.text !== "string") return [];
        if (!["dna", "product", "sop"].includes(it.kind)) return [];
        return [{ id: String(it.id ?? newId("it")).slice(0, 80), kind: it.kind, title: it.title.slice(0, 200), text: it.text.slice(0, 2000), status: String(it.status ?? ""), source: String(it.source ?? "").slice(0, 200), path: typeof it.path === "string" && it.path.startsWith("/") && !it.path.startsWith("//") ? it.path.slice(0, 300) : null, demo: it.demo === true, module: id }];
      });
      b.sources[id] = { syncedAt: new Date().toISOString(), account: email, items };
      report.push({ id, ok: true, count: items.length });
    }
    save(b);
    return report;
  }

  function allItems(b = load()) {
    const synced = Object.values(b.sources).flatMap((s) => s.items ?? []);
    const uploads = b.uploads.filter((u) => !u.archived).map((u) => ({ id: u.id, kind: u.kind, title: u.title, text: u.text, status: u.unconfirmed ? "unconfirmed" : "uploaded", unconfirmed: Boolean(u.unconfirmed), source: `${u.sourceLabel ?? "Nạp tay"} bởi ${u.by} · ${u.at.slice(0, 10)}`, path: null, demo: false, module: "upload" }));
    return [...uploads, ...synced];
  }

  function stats() {
    const b = load(), items = allItems(b);
    return {
      engine: engineName(),
      sources: Object.fromEntries(Object.entries(b.sources).map(([k, v]) => [k, { syncedAt: v.syncedAt, account: v.account, count: v.items.length, dna: v.items.filter((i) => i.kind === "dna").length, product: v.items.filter((i) => i.kind === "product").length }])),
      counts: { sop: items.filter((i) => i.kind === "sop").length, unconfirmed: items.filter((i) => i.unconfirmed).length, dna: items.filter((i) => i.kind === "dna").length, product: items.filter((i) => i.kind === "product").length, uploads: b.uploads.filter((u) => !u.archived).length, lessons: b.lessons.filter((l) => l.status === "approved").length, lessonsPending: b.lessons.filter((l) => l.status === "pending").length },
      uploads: b.uploads.filter((u) => !u.archived).map(({ text, ...u }) => ({ ...u, chars: text.length, preview: text.slice(0, 220) })),
      items: items.map(({ text, ...i }) => ({ ...i, preview: text.slice(0, 160) })),
      lessons: b.lessons.slice(-100).reverse()
    };
  }

  function upload(user, { kind, title, text, unconfirmed, sourceLabel }) {
    if (!["dna", "product", "sop"].includes(kind)) throw Object.assign(new Error("Loại phải là dna hoặc product"), { status: 400 });
    const t = String(title ?? "").trim().slice(0, 200), body = String(text ?? "").trim();
    if (!t || body.length < 20) throw Object.assign(new Error("Cần tiêu đề và nội dung ít nhất 20 ký tự"), { status: 400 });
    if (body.length > 60000) throw Object.assign(new Error("Nội dung quá 60.000 ký tự, chia nhỏ thành nhiều lần nạp"), { status: 400 });
    const b = load();
    // Văn bản dài: cắt thành đoạn ~1.800 ký tự theo đoạn văn để trích đúng phần liên quan
    const parts = [];
    let cur = "";
    for (const para of body.split(/\n{2,}/)) {
      if ((cur + "\n\n" + para).length > 1800 && cur) { parts.push(cur); cur = para; } else cur = cur ? `${cur}\n\n${para}` : para;
    }
    if (cur) parts.push(cur);
    const group = newId("up");
    parts.forEach((p, i) => b.uploads.push({ id: `${group}_${i + 1}`, group, kind, title: parts.length > 1 ? `${t} (phần ${i + 1}/${parts.length})` : t, text: p.slice(0, 2000), by: user.name || user.email, at: new Date().toISOString(), unconfirmed: Boolean(unconfirmed), sourceLabel: typeof sourceLabel === "string" ? sourceLabel.slice(0, 80) : null }));
    save(b);
    return { group, parts: parts.length };
  }
  function archiveUpload(group) {
    const b = load();
    let n = 0;
    for (const u of b.uploads) if (u.group === group && !u.archived) { u.archived = true; n++; }
    save(b);
    return n;
  }

  /* ----- Bài học từ vòng góp ý ----- */
  function addLesson(user, { question, answer, correction, logId }) {
    const b = load();
    const l = { id: newId("ls"), question: String(question ?? "").slice(0, 1000), answer: String(answer ?? "").slice(0, 3000), correction: String(correction ?? "").slice(0, 2000), logId: logId ?? null, status: "pending", by: user.name || user.email, at: new Date().toISOString() };
    b.lessons.push(l);
    save(b);
    return l;
  }
  function decideLesson(user, id, status, correction) {
    if (!["approved", "rejected"].includes(status)) throw Object.assign(new Error("Trạng thái không hợp lệ"), { status: 400 });
    const b = load();
    const l = b.lessons.find((x) => x.id === id);
    if (!l) throw Object.assign(new Error("Không thấy bài học"), { status: 404 });
    if (typeof correction === "string" && correction.trim()) l.correction = correction.trim().slice(0, 2000);
    if (status === "approved" && !l.correction) throw Object.assign(new Error("Cần ghi câu trả lời đúng trước khi duyệt"), { status: 400 });
    Object.assign(l, { status, decidedBy: user.name || user.email, decidedAt: new Date().toISOString() });
    save(b);
    return l;
  }

  /* ----- Hỏi đáp ----- */
  function systemPrompt({ docs, lessons, metrics, page, approvalsLine }) {
    return [
      "Bạn là Trợ lý TAKI ONE, trợ lý nội bộ của doanh nghiệp đang dùng phần mềm quản trị TAKI ONE (9 hệ: CRM, Đơn hàng, Đối tác, Nhân sự, Workspace, Tri thức, Ads, SEO, Video).",
      "Trả lời bằng tiếng Việt, xưng 'tôi', ngắn gọn, đi thẳng vào kết luận.",
      "QUY TẮC BẮT BUỘC:",
      "1. Chỉ dùng thông tin trong các khối NGUỒN bên dưới. Không bịa số liệu, giá, tên khách, tên sản phẩm. Thiếu thông tin thì nói rõ 'Chưa có dữ liệu trong TAKI ONE về …' và gợi ý trang nên mở.",
      "2. Mỗi ý lấy từ nguồn phải ghi mã nguồn trong ngoặc vuông, ví dụ [N3]. Không ghi mã nguồn không tồn tại.",
      "3. Nguồn có nhãn DEMO là dữ liệu mô phỏng: khi dùng phải nói rõ 'theo dữ liệu mô phỏng'.",
      "4. Hai nguồn mâu thuẫn: nêu cả hai, không tự chọn bên.",
      "5. Không hứa thu nhập, không chê đối thủ, không dùng dấu gạch ngang dài.",
      "6. Bạn chỉ đọc. Không tự duyệt, sửa, xoá, gửi gì. Muốn thao tác thì chỉ trang cần mở theo cú pháp [[mở:<mã hệ>:<đường dẫn>]] lấy từ nguồn (ví dụ [[mở:orders:/receivables]]).",
      "7. BÀI HỌC ĐÃ DUYỆT ưu tiên cao nhất: nếu câu hỏi trùng ý, trả lời theo bài học.",
      "8. Nguồn có nhãn CHƯA CHỐT là thông tin CEO chưa xác nhận (giá, số liệu, mô tả): khi dùng phải nói rõ 'thông tin chưa được chốt chính thức', không trình bày như sự thật.",
      "9. Chỉ khi người dùng NHỜ tạo/giao việc, soạn đúng một khối nháp ở cuối câu trả lời theo dạng: [[nháp-việc:{\"title\":\"…\",\"description\":\"…\",\"dueDate\":\"YYYY-MM-DD hoặc null\"}]] (JSON hợp lệ, title ≤ 120 ký tự). Nói rõ người dùng cần bấm duyệt thì việc mới được tạo trong Workspace.",
      "",
      `TRANG NGƯỜI DÙNG ĐANG XEM: ${page}`,
      "",
      "=== BÀI HỌC ĐÃ DUYỆT ===",
      lessons.length ? lessons.map((l, i) => `[B${i + 1}] Hỏi: ${l.question}\nTrả lời đúng: ${l.correction}`).join("\n\n") : "(chưa có)",
      "",
      "=== NGUỒN: DNA DOANH NGHIỆP, SẢN PHẨM ===",
      docs.length ? docs.map((d, i) => `[N${i + 1}] (${d.kind === "product" ? "Sản phẩm" : d.kind === "sop" ? "Quy trình" : "DNA"}${d.demo ? ", DEMO" : ""}${d.unconfirmed ? ", CHƯA CHỐT" : ""}; ${d.module === "upload" ? "nạp tay" : `hệ ${d.module}`}${d.path ? `; trang ${d.module}:${d.path}` : ""}) ${d.title}\n${d.text}\nNguồn: ${d.source}`).join("\n\n") : "(không có mục nào khớp câu hỏi)",
      "",
      "=== NGUỒN: SỐ LIỆU SỐNG 9 HỆ (đọc lúc hỏi) ===",
      metrics,
      approvalsLine
    ].join("\n");
  }

  const chatFile = (email) => join(dataDir, "ai-chats", `${createHash("sha256").update(email).digest("hex").slice(0, 24)}.json`);
  function chatHistory(user) { return readJsonFile(chatFile(user.email), []); }
  function clearChat(user) { writeJsonFile(chatFile(user.email), []); }
  function remember(user, q, a, meta) { const h = chatHistory(user); h.push({ role: "user", content: q, at: new Date().toISOString() }, { role: "assistant", content: a, at: new Date().toISOString(), ...meta }); writeJsonFile(chatFile(user.email), h.slice(-40)); }

  async function ask(user, { question, page, history, liveMetrics, approvalsLine, onDelta }) {
    const q = String(question ?? "").trim().slice(0, 2000);
    if (!q) throw Object.assign(new Error("Câu hỏi trống"), { status: 400 });
    const b = load();
    const ctxQuery = [q, ...(history ?? []).filter((h) => h.role === "user").slice(-2).map((h) => h.content)].join(" ");
    const docs = rank(allItems(b), ctxQuery, 12);
    const lessons = rank(b.lessons.filter((l) => l.status === "approved").map((l) => ({ ...l, title: l.question, text: l.correction })), ctxQuery, 5);
    const system = systemPrompt({ docs, lessons, metrics: liveMetrics, page: page || "Không rõ", approvalsLine: approvalsLine || "" });
    if (!history?.length) history = chatHistory(user).slice(-6);
    const msgs = [...(history ?? []).slice(-6).map((h) => ({ role: h.role === "assistant" ? "assistant" : "user", content: String(h.content ?? "").slice(0, 3000) })), { role: "user", content: q }];
    const r = onDelta ? await completeStream(system, msgs, onDelta) : await complete(system, msgs);
    const sources = docs.map((d, i) => ({ ref: `N${i + 1}`, title: d.title, module: d.module, path: d.path, demo: d.demo, kind: d.kind }));
    const entry = { id: newId("ai"), at: new Date().toISOString(), by: user.email, page, question: q, ok: r.ok, answer: r.ok ? r.text : null, error: r.ok ? null : r.error, engine: r.engine, ms: r.ms, sources: sources.map((s) => s.ref + " " + s.title), lessons: lessons.map((l) => l.id), vote: null };
    const log = readJsonFile(LOG, []);
    log.push(entry);
    writeJsonFile(LOG, log.slice(-2000));
    if (r.ok) remember(user, q, r.text, { id: entry.id, sources: sources.filter((x) => r.text.includes(`[${x.ref}]`)) });
    return r.ok ? { id: entry.id, answer: r.text, sources, lessonsUsed: lessons.length, engine: r.engine, ms: r.ms } : { id: entry.id, error: r.error, message: r.message, engine: r.engine };
  }

  function vote(user, { id, vote: v, correction }) {
    const log = readJsonFile(LOG, []);
    const e = log.find((x) => x.id === id);
    if (!e) throw Object.assign(new Error("Không thấy câu trả lời"), { status: 404 });
    if (!["up", "down"].includes(v)) throw Object.assign(new Error("vote phải là up hoặc down"), { status: 400 });
    e.vote = v;
    writeJsonFile(LOG, log);
    // 👎 đưa vào hàng bài học chờ duyệt: đây là vòng phản hồi để trợ lý học từ sai sót
    if (v === "down") return { lesson: addLesson(user, { question: e.question, answer: e.answer, correction, logId: e.id }) };
    return { ok: true };
  }

  function aiStats() {
    const log = readJsonFile(LOG, []);
    const ok = log.filter((e) => e.ok);
    return { total: log.length, ok: ok.length, up: log.filter((e) => e.vote === "up").length, down: log.filter((e) => e.vote === "down").length, avgMs: ok.length ? Math.round(ok.reduce((s, e) => s + (e.ms ?? 0), 0) / ok.length) : null, recent: log.slice(-20).reverse().map(({ answer, ...e }) => ({ ...e, answer: answer ? answer.slice(0, 300) : null })) };
  }

  return { sync, stats, upload, archiveUpload, ask, vote, decideLesson, aiStats, chatHistory, clearChat };
}
