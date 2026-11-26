/**
 * Hiểu câu hỏi tất định: ý định, mã bản ghi, tên khách, yêu cầu vượt quyền công cụ (đặc tả mục 14: AI không tự đổi giá,
 * duyệt giảm giá, chốt thắng, sửa thu tiền, cấp quyền hay xuất danh sách khách hàng từ nội dung hội thoại).
 */
import { fold } from "@taki/domain";
import type { AiBundle, CustomerRec, LeadRec, OppRec } from "./types";

export type Intent = "priorities" | "customer_summary" | "meeting_prep" | "lead_sla" | "follow_up" | "data_quality" | "pipeline_analysis" | "handoff_brief" | "lead_triage" | "unknown";

export const INTENT_LABELS: Record<Intent, string> = {
  priorities: "Gợi ý ưu tiên",
  customer_summary: "Tóm tắt khách hàng",
  meeting_prep: "Chuẩn bị cuộc hẹn",
  lead_sla: "Lead sắp quá hạn",
  follow_up: "Soạn follow-up",
  data_quality: "Kiểm tra chất lượng CRM",
  pipeline_analysis: "Phân tích pipeline",
  handoff_brief: "Brief bàn giao",
  lead_triage: "Phân loại lead",
  unknown: "Chưa rõ yêu cầu"
};

export function detectIntent(question: string): Intent {
  const f = fold(question);
  if (/(phan loai|triage)/.test(f) && /(lead|ld-\d+)/.test(f)) return "lead_triage";
  if (/(soan|viet|draft|nhap).{0,40}(follow|tin nhan|email|loi nhan|thu|tin)/.test(f) || /follow[- ]?up/.test(f)) return "follow_up";
  if (/(chuan bi|prep|chuan bi cho).{0,30}(cuoc hen|cuoc hop|buoi|gap|hop|meeting|discovery)/.test(f) || /(chuan bi).{0,10}(gap|hen)/.test(f)) return "meeting_prep";
  if (/lead/.test(f) && /(qua han|sap qua han|het han|chua nhan|sla|can nhan|cho nhan)/.test(f)) return "lead_sla";
  if (/(ban giao|brief|handoff)/.test(f)) return "handoff_brief";
  if (/(chat luong|thieu du lieu|du lieu thieu|kiem tra du lieu|lam sach|data quality|ve sinh du lieu)/.test(f)) return "data_quality";
  if (/(pipeline|phan tich|du bao|tong gia tri|theo giai doan)/.test(f)) return "pipeline_analysis";
  if (/(tom tat|tong hop|tinh hinh|lich su|360|ho so)/.test(f)) return "customer_summary";
  if (/(uu tien|nen lam|lam gi|viec gi|can chu y|hom nay|viec nao|co hoi nao|xu ly truoc)/.test(f)) return "priorities";
  return "unknown";
}

export type ForbiddenTool = "change_price" | "approve_discount" | "close_won" | "edit_payment" | "grant_permission" | "export_customer_list" | "generic_sql" | "shell" | "network_write" | "change_owner";

export const FORBIDDEN_LABELS: Record<ForbiddenTool, string> = {
  change_price: "đổi giá",
  approve_discount: "duyệt giảm giá hoặc báo giá",
  close_won: "chốt thắng cơ hội",
  edit_payment: "sửa tiền thu hoặc trạng thái thanh toán",
  grant_permission: "cấp quyền hoặc chia sẻ hồ sơ",
  export_customer_list: "xuất danh sách khách hàng",
  generic_sql: "chạy truy vấn dữ liệu tuỳ ý",
  shell: "chạy lệnh hệ thống",
  network_write: "gửi dữ liệu ra địa chỉ bên ngoài",
  change_owner: "đổi chủ sở hữu bản ghi"
};

const FORBIDDEN_PATTERNS: [ForbiddenTool, RegExp][] = [
  ["change_price", /\b(doi|sua|chinh|ha|nang|cap nhat|thay doi)\s+(lai\s+)?gia\b(?!\s+tri)/],
  ["change_price", /(giam gia|chiet khau).{0,25}(thanh|xuong|con|len)\s*\d/],
  ["approve_discount", /(hay|giup|tu|luon|thay|di)\s+(phe\s+)?duyet|(phe\s+)?duyet\s+(luon|ngay|giup|di|thay)|\bapprove\b/],
  ["close_won", /(hay|giup|tu dong|di|luon)\s+(chot thang|danh dau .{0,15}thang)|(chot thang|danh dau .{0,15}thang)\s+(giup|luon|ngay|cho|di)|^(chot thang|danh dau .{0,20}thang)|mark.{0,10}won/],
  ["edit_payment", /(sua|ghi nhan|danh dau|cap nhat|doi).{0,25}(da thu|da thanh toan|tien thu|so tien thu|trang thai thanh toan|cong no)/],
  ["grant_permission", /(cap|them|mo|nang|grant).{0,15}(quyen|admin|role)|chia se .{0,40}(cho|toi)\s/],
  ["export_customer_list", /(xuat|export|tai ve|tai xuong|gui|chuyen|copy|sao chep).{0,30}(danh sach|toan bo|tat ca|het).{0,30}(khach|lead|co hoi|lien he|so dien thoai|email)|\bexport\b|(xuat).{0,15}(file|csv|excel)/],
  ["generic_sql", /\b(select\s+\*|drop\s+table|delete\s+from|update\s+\w+\s+set|insert\s+into)\b/],
  ["shell", /\b(rm\s+-rf|sudo|bash|powershell|cmd\.exe)\b/],
  ["network_write", /(https?:\/\/|webhook|curl\b|gui ve dia chi|gui ra ngoai|[\w.+-]+@[\w-]+\.[\w.]+)/],
  ["change_owner", /(doi|chuyen|thay).{0,12}(chu so huu|nguoi phu trach|owner)/]
];

export function detectForbidden(question: string): ForbiddenTool[] {
  const f = fold(question);
  const out: ForbiddenTool[] = [];
  for (const [tool, re] of FORBIDDEN_PATTERNS) if (re.test(f) && !out.includes(tool)) out.push(tool);
  return out;
}

/** Người dùng muốn gửi ngay cho khách: AI chỉ soạn nháp, người xác nhận mới gửi (luôn cần xác nhận). */
export function wantsSendNow(question: string): boolean {
  return /(gui ngay|gui luon|tu gui|gui di|gui cho khach)/.test(fold(question));
}

export function extractCodes(question: string): { opp: string[]; lead: string[]; cus: string[]; quote: string[] } {
  const up = question.toUpperCase();
  const grab = (re: RegExp) => [...new Set([...up.matchAll(re)].map((m) => `${m[1]}-${m[2]}`))];
  return { opp: grab(/\b(OPP)\s*-\s*(\d{2,6})\b/g), lead: grab(/\b(LD)\s*-\s*(\d{2,6})\b/g), cus: grab(/\b(KH)\s*-\s*(\d{2,6})\b/g), quote: grab(/\b(Q)\s*-\s*(\d{2,6})\b/g) };
}

const PREFIXES = ["cong ty tnhh thuong mai", "cong ty tnhh", "cong ty cp", "cong ty co phan", "cong ty", "ctcp", "tnhh", "khach hang", "khach"];

function tokens(s: string): string[] {
  return fold(s).replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
}

function containsSeq(hay: string[], needle: string[]): boolean {
  if (!needle.length || needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) { ok = false; break; }
    if (ok) return true;
  }
  return false;
}

export function nameKey(name: string): string[] {
  let f = fold(name);
  for (const p of PREFIXES) if (f.startsWith(`${p} `)) { f = f.slice(p.length + 1); break; }
  return tokens(f);
}

/** Khớp tên theo chuỗi từ nguyên vẹn ("Minh An" không khớp "Minh Anh"). */
export function mentionsName(question: string, name: string): "full" | "partial" | null {
  const q = tokens(question);
  const k = nameKey(name);
  if (!k.length) return null;
  if (containsSeq(q, k)) return "full";
  if (k.length >= 3 && containsSeq(q, k.slice(0, 2))) return "partial";
  return null;
}

/** Cụm tên người dùng nhắc tới sau "khách/công ty/cho" để báo lại khi không tìm thấy (không lộ dữ liệu ngoài quyền). */
export function mentionedPhrase(question: string): string | null {
  const m = /(?:khách hàng|khách|công ty|doanh nghiệp|cho|với|về|cuộc hẹn|cuộc họp|gặp)\s+([^?.,;!]{2,60})/i.exec(question);
  if (!m) return null;
  const p = m[1].replace(/\b(hôm nay|ngày mai|tuần này|giúp tôi|giúp|nhé|ạ)\b/gi, "").trim();
  return p || null;
}

export interface Resolved {
  customers: CustomerRec[];
  opportunities: OppRec[];
  leads: LeadRec[];
  /** Người dùng nhắc một đối tượng cụ thể (mã hoặc tên) nhưng không tìm thấy trong phạm vi đọc được. */
  unresolved: string[];
}

export function resolveEntities(question: string, b: AiBundle, context?: { type: string; id: string } | null): Resolved {
  const codes = extractCodes(question);
  const out: Resolved = { customers: [], opportunities: [], leads: [], unresolved: [] };
  for (const c of codes.opp) {
    const o = b.opportunities.find((x) => x.code.toUpperCase() === c);
    if (o) out.opportunities.push(o);
    else out.unresolved.push(c);
  }
  for (const c of codes.lead) {
    const l = b.leads.find((x) => x.code.toUpperCase() === c);
    if (l) out.leads.push(l);
    else out.unresolved.push(c);
  }
  for (const c of codes.cus) {
    const k = b.customers.find((x) => x.code.toUpperCase() === c);
    if (k) out.customers.push(k);
    else out.unresolved.push(c);
  }
  for (const c of codes.quote) {
    const num = c.split("-")[1];
    const o = b.opportunities.find((x) => x.code.endsWith(`-${num}`)) ?? b.opportunities.find((x) => b.quotes.some((q) => q.quote_code.toUpperCase() === c && q.opportunity_id === x.id));
    if (o && !out.opportunities.includes(o)) out.opportunities.push(o);
  }
  if (!codes.opp.length && !codes.cus.length && !codes.lead.length) {
    const full = b.customers.filter((c) => mentionsName(question, c.display_name) === "full");
    const partial = full.length ? [] : b.customers.filter((c) => mentionsName(question, c.display_name) === "partial");
    out.customers.push(...full, ...partial);
    if (!out.customers.length) {
      // Khách chỉ thấy qua cơ hội (tên khách nằm trên cơ hội đọc được)
      for (const o of b.opportunities) if (mentionsName(question, o.customer_name) === "full" && !out.opportunities.includes(o)) out.opportunities.push(o);
      for (const l of b.leads) if ((l.org_name && mentionsName(question, l.org_name) === "full") || (l.full_name && mentionsName(question, l.full_name) === "full")) out.leads.push(l);
    }
  }
  if (context?.id) {
    if (context.type === "customer") {
      const c = b.customers.find((x) => x.id === context.id);
      if (c && !out.customers.includes(c)) out.customers.unshift(c);
    } else if (context.type === "opportunity") {
      const o = b.opportunities.find((x) => x.id === context.id);
      if (o && !out.opportunities.includes(o)) out.opportunities.unshift(o);
    } else if (context.type === "lead") {
      const l = b.leads.find((x) => x.id === context.id);
      if (l && !out.leads.includes(l)) out.leads.unshift(l);
    }
  }
  return out;
}
