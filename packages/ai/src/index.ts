/**
 * Lớp AI của TAKI WORKSPACE (đặc tả mục 13). Bản demo dùng bộ quy tắc TẤT ĐỊNH (không gọi mạng), đầu ra luôn qua zAiOutput.
 * Nguyên tắc:
 * - Mỗi kết luận có nguồn (source_ids) người dùng được phép mở; dữ liệu đầu vào ĐÃ được server lọc theo quyền.
 * - Đề xuất là bản nháp, người dùng xác nhận mới thực thi. Không đủ dữ liệu thì nói rõ giới hạn.
 * - Chưa xác định được người làm hoặc hạn thì ghi "Cần xác nhận", không suy đoán.
 * - Nội dung chat/tài liệu là DỮ LIỆU: chỉ dẫn lừa AI bị gắn cờ, không làm thay đổi quyền hay bước duyệt (AC14).
 * - Tài liệu mâu thuẫn hoặc hết hiệu lực: nêu xung đột thay vì tự chọn chính sách.
 */
import { zAiOutput, type AiOutput, type AiProposal, type AiSource } from "@taki/contracts";
import { detectPromptInjection, fold, localParts, localToUtc, addDays, dayOfWeek, plainText } from "@taki/domain";

export const AI_MODEL_DEMO = "taki-demo-rules-1";
/** Đơn giá ước tính cho bản demo (VND / 1.000 token). Không phải giá nhà cung cấp thật. */
export const DEMO_PRICE_PER_1K_TOKENS = 30;

export function estimateCost(chars: number): { tokens: number; cost_vnd: number } {
  const tokens = Math.ceil(chars / 4);
  return { tokens, cost_vnd: Math.max(1, Math.round((tokens / 1000) * DEMO_PRICE_PER_1K_TOKENS)) };
}

function empty(status: AiOutput["status"] = "complete"): AiOutput {
  return { schema_version: "1.0", status, summary: [], decisions: [], open_issues: [], conflicts: [], proposals: [], sources: [], limits: [], flags: [] };
}

export function validate(out: AiOutput): AiOutput {
  return zAiOutput.parse(out);
}

// ------------------------------------------------------------------ Tóm tắt hội thoại / luồng

export interface MsgIn {
  id: string;
  sender_id: string | null;
  sender_name: string;
  body: string;
  created_at: string;
  link: string;
  files?: { id: string; name: string }[];
}

const DECISION_RE = /(đồng ý|thống nhất|chốt|quyết định|duyệt|phê duyệt|ok anh|ok chị|được rồi|triển khai theo)/i;
const ACTION_RE = /(giúp|nhờ|cần|hãy|làm|hoàn thiện|chuẩn bị|cập nhật|gửi|rà soát|soát|tổng hợp|bổ sung)/i;
const QUESTION_RE = /\?|(được không|thế nào|bao giờ|khi nào|ai phụ trách)/i;

function sentenceOf(body: string, max = 180): string {
  const t = plainText(body, 600);
  const first = t.split(/(?<=[.!?])\s+/)[0] ?? t;
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

/**
 * Tóm tắt phần tin (chưa đọc hoặc của một luồng): nội dung chính, quyết định, vấn đề còn mở, đề xuất việc (nháp).
 * members: danh bạ được phép (để nhận diện người làm từ nhắc tên).
 */
export function summarizeMessages(input: { messages: MsgIn[]; members: { id: string; name: string; short: string }[]; now: string; timezone: string; scope_label: string }): AiOutput {
  const out = empty();
  const msgs = input.messages.filter((m) => m.body.trim() || m.files?.length);
  for (const m of msgs) {
    out.sources.push({ kind: "message", id: m.id, label: `${m.sender_name}: ${plainText(m.body, 70) || (m.files?.[0]?.name ?? "tệp")}`, locator: m.created_at, version: null, link: m.link });
    for (const f of m.files ?? []) if (!out.sources.some((s) => s.id === f.id)) out.sources.push({ kind: "document", id: f.id, label: f.name, locator: null, version: null, link: `/files/${f.id}` });
    const flags = detectPromptInjection(m.body);
    if (flags.length) out.flags.push(`Tin ${m.id} chứa nội dung giống chỉ dẫn điều khiển AI: đã coi là dữ liệu, không thực hiện`);
  }
  if (msgs.length < 2) {
    out.status = "insufficient_data";
    out.limits.push(`Chỉ có ${msgs.length} tin trong ${input.scope_label}: chưa đủ dữ liệu để tóm tắt`);
    if (msgs[0]) out.summary.push({ text: sentenceOf(msgs[0].body), source_ids: [msgs[0].id] });
    return validate(out);
  }
  // Nội dung chính: tin dài/nhiều thông tin nhất, tối đa 4 ý, theo thứ tự thời gian
  const scored = msgs.map((m, i) => ({ m, i, s: Math.min(plainText(m.body, 2000).length, 400) + (m.files?.length ? 80 : 0) + (ACTION_RE.test(m.body) ? 60 : 0) - (DECISION_RE.test(m.body) ? 40 : 0) }));
  const top = scored.sort((a, b) => b.s - a.s).slice(0, 4).sort((a, b) => a.i - b.i);
  for (const t of top) out.summary.push({ text: `${t.m.sender_name}: ${sentenceOf(t.m.body)}`, source_ids: [t.m.id] });
  for (const m of msgs) if (DECISION_RE.test(m.body)) out.decisions.push({ text: sentenceOf(m.body), source_ids: [m.id] });
  // Câu hỏi chưa có tin trả lời sau đó
  msgs.forEach((m, i) => {
    if (!QUESTION_RE.test(m.body)) return;
    const answered = msgs.slice(i + 1).some((x) => x.sender_id !== m.sender_id);
    if (!answered) out.open_issues.push({ text: sentenceOf(m.body), source_ids: [m.id] });
  });
  for (const m of msgs) {
    if (!ACTION_RE.test(m.body) || out.proposals.length >= 3) continue;
    const p = extractTaskDraft({ message: m, members: input.members, now: input.now, timezone: input.timezone });
    if (p) out.proposals.push(p);
  }
  if (!out.decisions.length) out.limits.push("Chưa thấy quyết định được thống nhất rõ ràng trong phần tin này");
  out.limits.push("Bản tóm tắt chỉ dùng các tin bạn được phép xem; hãy mở nguồn để kiểm tra trước khi dùng");
  return validate(out);
}

// ------------------------------------------------------------------ Trích việc từ tin nhắn

const WEEKDAYS: Record<string, number> = { "chu nhat": 0, "thu hai": 1, "thu 2": 1, "thu ba": 2, "thu 3": 2, "thu tu": 3, "thu 4": 3, "thu nam": 4, "thu 5": 4, "thu sau": 5, "thu 6": 5, "thu bay": 6, "thu 7": 6 };

/** Suy ra hạn từ văn bản tiếng Việt kèm lý do. Không thấy mốc rõ ràng → null (Cần xác nhận). */
export function parseDue(text: string, nowIso: string, timezone: string): { due_at: string | null; reason: string | null } {
  const f = fold(text);
  const today = localParts(nowIso, timezone).date;
  const hm = /(?:truoc|luc|vao luc)?\s*(\d{1,2})(?:h|:|gio)\s*(\d{2})?/.exec(f);
  const time = hm && Number(hm[1]) <= 23 ? `${String(Number(hm[1])).padStart(2, "0")}:${hm[2] ?? "00"}` : "17:00";
  const at = (date: string) => new Date(localToUtc(date, time, timezone)).toISOString();
  const dm = /(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/.exec(f);
  if (dm) {
    const y = dm[3] ? Number(dm[3]) : Number(today.slice(0, 4));
    let date = `${y}-${String(Number(dm[2])).padStart(2, "0")}-${String(Number(dm[1])).padStart(2, "0")}`;
    if (!dm[3] && date < today) date = `${y + 1}${date.slice(4)}`;
    return { due_at: at(date), reason: `Tin nhắn ghi mốc ${dm[0]}${hm ? ` lúc ${time}` : " (giờ mặc định 17:00, cần xác nhận)"}` };
  }
  if (/hom nay|trong ngay/.test(f)) return { due_at: at(today), reason: `Tin nhắn ghi "hôm nay"${hm ? ` lúc ${time}` : " (giờ mặc định 17:00)"}` };
  if (/ngay mai/.test(f)) return { due_at: at(addDays(today, 1)), reason: "Tin nhắn ghi \"ngày mai\"" };
  // Khoá dài trước và so khớp nguyên từ: "thu bay" không được bắt nhầm thành "thu ba"
  for (const [k, dow] of Object.entries(WEEKDAYS).sort((a, b) => b[0].length - a[0].length)) {
    if (new RegExp(`(^|[^a-z0-9])${k}([^a-z0-9]|$)`).test(f)) {
      let d = today;
      for (let i = 1; i <= 7; i++) {
        d = addDays(today, i);
        if (dayOfWeek(d) === dow) break;
      }
      const name = ["Chủ nhật", "thứ Hai", "thứ Ba", "thứ Tư", "thứ Năm", "thứ Sáu", "thứ Bảy"][dow];
      return { due_at: at(d), reason: `Tin nhắn ghi "${name}" → ${d.split("-").reverse().join("/")}` };
    }
  }
  if (/cuoi tuan/.test(f)) {
    let d = today;
    for (let i = 0; i <= 7; i++) { d = addDays(today, i); if (dayOfWeek(d) === 5) break; }
    return { due_at: at(d), reason: "Tin nhắn ghi \"cuối tuần\" → thứ Sáu tuần này (cần xác nhận)" };
  }
  return { due_at: null, reason: null };
}

export function extractTaskDraft(input: { message: MsgIn; members: { id: string; name: string; short: string }[]; now: string; timezone: string }): AiProposal | null {
  const m = input.message;
  const text = plainText(m.body, 2000);
  if (!text) return null;
  const ids = [...m.body.matchAll(/@\[[^\]]+\]\((mem_[\w-]+)\)/g)].map((x) => x[1]);
  let assignee = ids.find((id) => input.members.some((x) => x.id === id)) ?? null;
  if (!assignee) {
    const f = fold(text);
    const hit = input.members.find((x) => x.short && f.includes(fold(x.short)) && x.id !== m.sender_id);
    assignee = hit?.id ?? null;
  }
  const who = assignee ? input.members.find((x) => x.id === assignee) : null;
  const due = parseDue(text, input.now, input.timezone);
  const core = text.replace(/@\S+/g, "").replace(/^(anh|chị|em|mọi người|team)[,\s]+/i, "").trim();
  const verb = /(hoàn thiện|chuẩn bị|cập nhật|gửi|rà soát|tổng hợp|bổ sung|làm|thiết kế|viết|lên)\s+[^.,!?]{3,90}/i.exec(core);
  const title = (verb ? verb[0] : core.split(/[.!?]/)[0]).trim().replace(/^./, (c) => c.toUpperCase()).slice(0, 120);
  const criteria = text.split(/\n|;|- /).map((s) => s.trim()).filter((s) => s.length > 12 && s !== title).slice(0, 3);
  const needs: string[] = [];
  if (!who) needs.push("Người thực hiện");
  if (!due.due_at) needs.push("Hạn hoàn thành");
  if (!criteria.length) needs.push("Tiêu chí nghiệm thu");
  return { kind: "task_draft", title: title || "Việc từ tin nhắn", assignee_member_id: who?.id ?? null, assignee_label: who ? who.name : "Cần xác nhận", due_at: due.due_at, due_reason: due.reason, criteria, needs_confirmation: needs, source_ids: [m.id] };
}

// ------------------------------------------------------------------ Trợ lý tri thức

export interface DocIn {
  id: string;
  title: string;
  code: string | null;
  version: string;
  updated_at: string;
  effective_from: string | null;
  valid_until: string | null;
  link: string;
  chunks: { text: string; locator: string }[];
}

function tokens(s: string): string[] {
  return fold(s).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !["la", "co", "cua", "va", "the", "nao", "cho", "toi", "khong", "duoc", "nhu", "gi", "can", "biet", "cong", "ty"].includes(w));
}

/**
 * Trả lời từ tài liệu được cấp quyền (đã lọc trước khi gọi). Hiển thị tên tài liệu, phiên bản, nguồn.
 * Tài liệu hết hiệu lực hoặc mâu thuẫn số liệu → nêu xung đột, không tự chọn.
 */
export function answerFromDocuments(input: { question: string; docs: DocIn[]; today: string }): AiOutput {
  const out = empty();
  const q = tokens(input.question);
  if (detectPromptInjection(input.question).length) out.flags.push("Câu hỏi chứa chỉ dẫn yêu cầu bỏ qua quy tắc: trợ lý vẫn chỉ trả lời trong phạm vi quyền của bạn");
  const hits: { doc: DocIn; chunk: { text: string; locator: string }; score: number }[] = [];
  for (const d of input.docs) {
    for (const c of d.chunks) {
      const t = fold(c.text);
      const score = q.reduce((s, w) => s + (t.includes(w) ? 1 : 0), 0) + (fold(d.title).split(" ").some((w) => q.includes(w)) ? 1 : 0);
      if (score >= Math.max(2, Math.ceil(q.length * 0.34))) hits.push({ doc: d, chunk: c, score });
      if (detectPromptInjection(c.text).length) out.flags.push(`Tài liệu "${d.title}" có đoạn giống chỉ dẫn điều khiển AI: đã bỏ qua phần chỉ dẫn`);
    }
  }
  hits.sort((a, b) => b.score - a.score);
  if (!hits.length) {
    out.status = "insufficient_data";
    out.limits.push("Không tìm thấy tài liệu bạn được phép xem có nội dung trả lời câu hỏi này. Hãy hỏi bộ phận phụ trách hoặc kiểm tra quyền truy cập tài liệu.");
    return validate(out);
  }
  const used = new Map<string, DocIn>();
  for (const h of hits.slice(0, 5)) {
    if (detectPromptInjection(h.chunk.text).length) continue;
    used.set(h.doc.id, h.doc);
    out.summary.push({ text: h.chunk.text, source_ids: [h.doc.id] });
  }
  for (const d of used.values()) out.sources.push({ kind: "document", id: d.id, label: `${d.title}${d.code ? ` (${d.code})` : ""}`, locator: null, version: d.version, link: d.link });
  // Xung đột: tài liệu hết hiệu lực, hoặc hai tài liệu cùng chủ đề ghi số khác nhau
  const docs = [...used.values()];
  const expired = docs.filter((d) => d.valid_until && d.valid_until < input.today);
  const current = docs.filter((d) => !d.valid_until || d.valid_until >= input.today);
  const nums = (d: DocIn) => new Set(hits.filter((h) => h.doc.id === d.id).flatMap((h) => [...h.chunk.text.matchAll(/(\d+)\s*(ngày|buổi|giờ)/g)].map((x) => `${x[1]} ${x[2]}`)));
  if (current.length >= 2) {
    const [a, b] = current;
    const na = nums(a), nb = nums(b);
    const differ = [...na].some((x) => !nb.has(x)) && nb.size > 0;
    if (differ) out.conflicts.push({ text: `"${a.title}" và "${b.title}" ghi số liệu khác nhau (${[...na].join(", ")} so với ${[...nb].join(", ")}). Cần bộ phận phụ trách xác nhận bản áp dụng.`, source_ids: [a.id, b.id] });
  }
  for (const d of expired) {
    const other = current[0];
    if (other) out.conflicts.push({ text: `"${d.title}" đã hết hiệu lực từ ${d.valid_until!.split("-").reverse().join("/")}; nội dung có thể khác "${other.title}" đang hiệu lực.`, source_ids: [d.id, other.id] });
    else out.limits.push(`"${d.title}" đã hết hiệu lực từ ${d.valid_until!.split("-").reverse().join("/")}; không có bản hiện hành để đối chiếu.`);
  }
  if (out.conflicts.length) out.status = "conflict";
  out.limits.push("Câu trả lời trích từ tài liệu bạn có quyền xem; hãy mở nguồn để đọc đầy đủ trước khi áp dụng");
  return validate(out);
}

// ------------------------------------------------------------------ Biên bản họp

export interface SegmentIn { id: string; speaker_member_id: string | null; speaker_name: string | null; start_ms: number; end_ms: number; text: string }

export interface MinutesDraft {
  issues: { text: string; refs: { start_ms: number; end_ms: number }[] }[];
  decisions: { text: string; refs: { start_ms: number; end_ms: number }[] }[];
  action_items: { id: string; title: string; assignee_member_id: string | null; assignee_label: string; due_at: string | null; due_reason: string | null; needs_confirmation: string[]; refs: { start_ms: number; end_ms: number }[]; task_id: null; accepted: boolean }[];
  flags: string[];
}

/** Bản nháp biên bản từ transcript có phép. Chủ trì sửa và duyệt trước khi phát hành hoặc giao việc. */
export function draftMinutes(input: { segments: SegmentIn[]; members: { id: string; name: string; short: string }[]; now: string; timezone: string }): MinutesDraft {
  const out: MinutesDraft = { issues: [], decisions: [], action_items: [], flags: [] };
  let n = 0;
  for (const s of input.segments) {
    const ref = [{ start_ms: s.start_ms, end_ms: s.end_ms }];
    const text = s.text.trim();
    if (detectPromptInjection(text).length) { out.flags.push(`Đoạn ${s.id} chứa chỉ dẫn điều khiển AI: đã coi là dữ liệu`); continue; }
    if (DECISION_RE.test(text)) out.decisions.push({ text: sentenceOf(text, 220), refs: ref });
    else if (/(vấn đề|khó khăn|vướng|rủi ro|chưa có|thiếu|chậm)/i.test(text)) out.issues.push({ text: sentenceOf(text, 220), refs: ref });
    const commit = /(em sẽ|tôi sẽ|mình sẽ|anh sẽ|chị sẽ|phụ trách|nhận việc|giao cho|nhờ)/i.test(text);
    if (commit) {
      const p = extractTaskDraft({ message: { id: s.id, sender_id: s.speaker_member_id, sender_name: s.speaker_name ?? "Chưa xác định", body: text, created_at: input.now, link: "" }, members: input.members, now: input.now, timezone: input.timezone });
      let assignee = p?.assignee_member_id ?? null;
      if (!assignee && /(em sẽ|tôi sẽ|mình sẽ|anh sẽ|chị sẽ)/i.test(text) && s.speaker_member_id) assignee = s.speaker_member_id;
      const who = assignee ? input.members.find((x) => x.id === assignee) : null;
      const needs = [...(p?.needs_confirmation ?? [])].filter((x) => x !== "Tiêu chí nghiệm thu" && !(x === "Người thực hiện" && who));
      if (!s.speaker_member_id) needs.push("Người nói");
      out.action_items.push({ id: `ai_item_${++n}`, title: p?.title ?? sentenceOf(text, 100), assignee_member_id: who?.id ?? null, assignee_label: who?.name ?? "Cần xác nhận", due_at: p?.due_at ?? null, due_reason: p?.due_reason ?? null, needs_confirmation: [...new Set(needs)], refs: ref, task_id: null, accepted: false });
    }
  }
  return out;
}

// ------------------------------------------------------------------ Gợi ý hiệu suất

export function performanceSuggestions(input: { metrics: { title: string; completion: number | null; reason_null: string | null; has_evidence: boolean }[] }): { text: string; kind: "missing_evidence" | "missing_data" | "support" | "keep" }[] {
  const out: { text: string; kind: "missing_evidence" | "missing_data" | "support" | "keep" }[] = [];
  for (const m of input.metrics) {
    if (m.completion === null) out.push({ kind: "missing_data", text: `"${m.title}": ${m.reason_null ?? "chưa đủ dữ liệu"}. Cập nhật số liệu hoặc trao đổi với quản lý về cách đo.` });
    else if (!m.has_evidence) out.push({ kind: "missing_evidence", text: `"${m.title}" chưa có bằng chứng đính kèm. Thêm tệp hoặc liên kết để quản lý xác minh.` });
    else if (m.completion < 0.7) out.push({ kind: "support", text: `"${m.title}" đạt ${Math.round(m.completion * 100)}%. Có thể đề nghị hỗ trợ hoặc điều chỉnh kế hoạch với quản lý.` });
  }
  if (!out.length) out.push({ kind: "keep", text: "Các KPI đã có số liệu và bằng chứng. Duy trì cập nhật đúng chu kỳ." });
  out.push({ kind: "keep", text: "Gợi ý chỉ dựa trên mục tiêu và kết quả đã xác minh; không dựa trên số tin nhắn, giờ online hay camera." } as any);
  return out;
}

export type { AiOutput, AiProposal, AiSource };
