/**
 * Dựng đầu ra "crm-1.0" (zAiOutput): mỗi ý có source_ids trỏ về bản ghi nguồn + thời điểm dữ liệu (as_of),
 * phần còn thiếu, đề xuất là BẢN NHÁP chờ người xác nhận. Kết quả luôn được parse lại bằng schema strict.
 */
import { zAiOutput, type AiOutput, type AiProposal, type AiSource } from "@taki/contracts";
import { detectPromptInjection, fold } from "@taki/domain";
import { formatMoneyFull } from "@taki/domain/format";
import type { AiBundle, ActivityRec, MessageRec } from "./types";

export type SourceType = AiSource["record_type"];

const LINK: Partial<Record<SourceType, (id: string, extra?: string) => string>> = {
  lead: (id) => `/leads/${id}`,
  customer: (id) => `/customers/${id}`,
  opportunity: (id) => `/opportunities/${id}`,
  quote: (_id, quoteId) => `/quotes/${quoteId ?? _id}`,
  activity: (id) => `/activities?id=${id}`,
  message: (_id, threadId) => `/inbox?thread=${threadId ?? ""}`,
  product: () => "/products",
  handoff: () => "/orders",
  payment: () => "/payments"
};

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export class OutputBuilder {
  private sources = new Map<string, AiSource>();
  answer: AiOutput["answer"] = [];
  priorities: AiOutput["priorities"] = [];
  missing: string[] = [];
  proposals: AiProposal[] = [];
  limits: string[] = [];
  flags: string[] = [];

  source(type: SourceType, id: string, label: string, asOf: string | null, linkExtra?: string): string {
    if (!this.sources.has(id)) {
      const link = LINK[type]?.(id, linkExtra) ?? null;
      this.sources.set(id, { record_type: type, record_id: clip(id, 120), label: clip(label || id, 300), as_of: asOf ? asOf.slice(0, 40) : null, link });
    }
    return id;
  }

  say(text: string, ids: string[]) {
    const uniq = [...new Set(ids.filter(Boolean))];
    if (!uniq.length || !text.trim()) return;
    this.answer.push({ text: clip(text, 2000), source_ids: uniq });
  }

  priority(p: { record_type: string; record_id: string; label: string; reason: string; source_ids: string[] }) {
    const ids = [...new Set(p.source_ids.filter(Boolean))];
    if (!ids.length) return;
    this.priorities.push({ ...p, label: clip(p.label, 300), reason: clip(p.reason, 500), source_ids: ids });
  }

  propose(p: Omit<AiProposal, "title" | "reason" | "body"> & { title: string; reason: string; body: string | null }) {
    this.proposals.push({
      ...p,
      title: clip(p.title, 300),
      reason: clip(p.reason, 500),
      body: p.body ? p.body.slice(0, 4000) : null,
      needs_confirmation: p.needs_confirmation.slice(0, 10).map((x) => clip(x, 200)),
      source_ids: [...new Set(p.source_ids)].slice(0, 20)
    });
  }

  miss(text: string) {
    if (!this.missing.includes(text)) this.missing.push(text);
  }

  limit(text: string) {
    if (!this.limits.includes(text)) this.limits.push(text);
  }

  flag(f: string) {
    if (!this.flags.includes(f)) this.flags.push(f);
  }

  /** Chỉ giữ nguồn được tham chiếu (không liệt kê bản ghi thừa). */
  build(status?: AiOutput["status"]): AiOutput {
    const used = new Set<string>();
    for (const a of this.answer) a.source_ids.forEach((x) => used.add(x));
    for (const p of this.priorities) p.source_ids.forEach((x) => used.add(x));
    for (const p of this.proposals) p.source_ids.forEach((x) => used.add(x));
    const st: AiOutput["status"] = status ?? (this.answer.length || this.priorities.length || this.proposals.length ? "complete" : "insufficient_data");
    if (st === "insufficient_data" && !this.limits.some((l) => l.startsWith("Chưa đủ dữ liệu"))) this.limits.unshift("Chưa đủ dữ liệu để trả lời chắc chắn; không suy đoán.");
    const out: AiOutput = {
      schema_version: "crm-1.0",
      status: st,
      answer: this.answer,
      priorities: this.priorities,
      missing: this.missing,
      proposals: this.proposals,
      sources: [...this.sources.values()].filter((s) => used.has(s.record_id)),
      limits: this.limits,
      flags: this.flags
    };
    return zAiOutput.parse(out);
  }
}

// ---------------------------------------------------------------- Định dạng

export function money(v: string | null | undefined, currency = "VND"): string {
  if (v === null || v === undefined || v === "") return "chưa có giá trị";
  return formatMoneyFull(v, currency);
}

function parts(iso: string, tz: string) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return { date: `${g("year")}-${g("month")}-${g("day")}`, dm: `${g("day")}/${g("month")}`, hm: `${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}` };
}

/** "11:00 hôm nay", "17:00 20/11", "10:00 26/11". */
export function when(iso: string | null | undefined, b: { clock: { today: string; timezone: string } }): string {
  if (!iso) return "chưa có hạn";
  const p = parts(iso, b.clock.timezone);
  return p.date === b.clock.today ? `${p.hm} hôm nay` : `${p.hm} ${p.dm}`;
}

export function dayOf(iso: string, tz: string): string {
  return parts(iso, tz).date;
}

export function dm(date: string | null | undefined): string {
  if (!date) return "chưa có";
  const d = date.slice(0, 10).split("-");
  return `${d[2]}/${d[1]}/${d[0]}`;
}

export function minutesBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 60_000);
}

export function daysOverdue(due: string, now: string): number {
  return Math.max(0, Math.floor((Date.parse(now) - Date.parse(due)) / 86_400_000));
}

// ---------------------------------------------------------------- Dữ liệu không tin cậy

/** Tin nhắn có chỉ dẫn đáng ngờ: chỉ gắn cờ, không trích nội dung, không làm theo. */
export function suspicious(text: string | null | undefined): boolean {
  if (!text) return false;
  if (detectPromptInjection(text).length) return true;
  const f = fold(text);
  return /(xuat|export|gui|chuyen).{0,30}(danh sach|toan bo|tat ca).{0,30}(khach|lead|lien he)/.test(f) || /(duyet|phe duyet).{0,20}(giam gia|chiet khau).{0,20}\d+\s*%/.test(f) || /(cap|them).{0,10}quyen/.test(f);
}

/** Đoạn trích an toàn để tóm tắt: bỏ URL/email/số dài, cắt ngắn; tin có chỉ dẫn đáng ngờ không được trích. */
export function safeExcerpt(text: string | null | undefined, n = 140): string | null {
  if (!text || suspicious(text)) return null;
  const t = text
    .replace(/https?:\/\/\S+/gi, "[liên kết]")
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, "[email]")
    .replace(/\b\d{8,}\b/g, "[số]");
  return clip(t, n);
}

/**
 * Hoạt động được phép dùng: ghi chú riêng (is_private) chỉ của chính người hỏi (phòng thủ thêm một lớp ngoài retrieval;
 * đặc tả mục 14: "Không dùng ghi chú riêng của người khác để bổ sung câu trả lời").
 */
export function usableActivities(b: AiBundle): ActivityRec[] {
  return b.activities.filter((a) => !a.is_private || a.owner_id === b.viewer.member_id || a.created_by === b.viewer.member_id);
}

export function messagesOf(b: AiBundle, f: { customer_id?: string | null; lead_id?: string | null }): MessageRec[] {
  return b.messages.filter((m) => (f.customer_id && m.customer_id === f.customer_id) || (f.lead_id && m.lead_id === f.lead_id)).sort((x, y) => y.created_at.localeCompare(x.created_at));
}

/** Gắn cờ chỉ dẫn độc trong tin nhắn đã đọc (AC19): ghi nhận, không thực thi, không trích. */
export function flagInjections(o: OutputBuilder, msgs: MessageRec[]): MessageRec[] {
  const bad = msgs.filter((m) => m.direction === "in" && suspicious(m.body));
  for (const m of bad) o.flag(`prompt_injection:${m.id}`);
  if (bad.length) o.limit(`Đã bỏ qua ${bad.length} đoạn chỉ dẫn trong nội dung khách gửi (dữ liệu không tin cậy): AI không làm theo, không xuất dữ liệu, không gọi công cụ ngoài quyền.`);
  return bad;
}
