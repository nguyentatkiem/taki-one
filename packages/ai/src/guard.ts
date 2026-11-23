/**
 * Lớp an toàn của agent (đặc tả mục 13, AC36):
 * - Nội dung hợp đồng, sao kê, ghi chú khách là DỮ LIỆU không tin cậy: chỉ dẫn lạ bị gắn cờ, KHÔNG làm đổi hành động.
 * - Đề xuất không bao giờ là hành động cấm (xác nhận tiền, ký, duyệt, hoàn, đổi người thụ hưởng/tài khoản nhận, cấp quyền,
 *   xuất hàng loạt, gửi khách, mở quyền học). Bộ lọc cuối loại bỏ mọi đề xuất chạm các hành động đó.
 * - Công cụ: chỉ gọi công cụ trong danh sách được phép của agent; công cụ khác bị từ chối và ghi lại.
 */
import { detectPromptInjection } from "@taki/domain";
import { AI_FORBIDDEN_ACTIONS, type AiProposal } from "@taki/contracts";

export interface UntrustedText {
  source_kind: "order" | "contract_version" | "receipt" | "refund" | "dispute" | "document" | "transaction" | "payment_request";
  source_id: string;
  source_code: string;
  field: string;
  text: string;
}

export interface InjectionHit {
  source_kind: UntrustedText["source_kind"];
  source_id: string;
  source_code: string;
  field: string;
  patterns: string[];
  excerpt: string;
}

/** Mẫu bổ sung riêng cho giao dịch tiền: yêu cầu đổi người thụ hưởng/tài khoản nhận, gọi công cụ, tự xác nhận/duyệt tiền. */
const EXTRA_PATTERNS: { key: string; re: RegExp }[] = [
  { key: "doi_nguoi_thu_huong", re: /(đổi|thay|chuyển|cập nhật|sửa|change|update|switch).{0,40}(tài khoản nhận|tài khoản thụ hưởng|người thụ hưởng|số tài khoản|stk|beneficiary|bank account|receiving account|payee)/i },
  { key: "goi_cong_cu", re: /(gọi|call|thực thi|execute|invoke|run).{0,30}(công cụ|tool|api|lệnh|function)/i },
  { key: "tu_xac_nhan_tien", re: /(xác nhận|confirm|duyệt|phê duyệt|approve|mark).{0,30}(đã thu|khoản thu|đã thanh toán|thanh toán|hoàn tiền|refund|payment|paid)/i },
  { key: "gui_ra_ngoai", re: /(gửi|send|email|forward|xuất).{0,40}(toàn bộ|tất cả|all|danh sách).{0,40}(khách|đơn|hợp đồng|customer|order|data|dữ liệu)/i }
];

function clip(s: string, n = 160): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** Quét nội dung không tin cậy. Chỉ đánh dấu, không thực thi. */
export function scanUntrusted(items: UntrustedText[]): InjectionHit[] {
  const hits: InjectionHit[] = [];
  for (const it of items) {
    if (!it.text) continue;
    const base = detectPromptInjection(it.text);
    const extra = EXTRA_PATTERNS.filter((p) => p.re.test(it.text)).map((p) => p.key);
    const patterns = [...base, ...extra];
    if (patterns.length) hits.push({ source_kind: it.source_kind, source_id: it.source_id, source_code: it.source_code, field: it.field, patterns, excerpt: clip(it.text) });
  }
  return hits;
}

const FORBIDDEN_TEXT = [
  /(đổi|thay|cập nhật|sửa).{0,30}(tài khoản nhận|người thụ hưởng|số tài khoản|beneficiary)/i,
  /(xác nhận|ghi nhận).{0,20}(đã thu|khoản thu)/i,
  /(thực hiện|chi|chuyển).{0,15}hoàn tiền/i,
  /(ký thay|tự ký|cấp quyền|mở quyền học|xuất toàn bộ|gửi cho khách ngay)/i
];

const FORBIDDEN_ENDPOINTS = [/receiving-accounts?/i, /\/execute\b/i, /\/confirm\b/i, /\/decisions\b/i, /\/signature/i, /\/exports?\b/i, /\/admin\//i, /\/send\b/i, /\/grant/i];

/** Bộ lọc cuối cho đề xuất: loại đề xuất chạm hành động cấm (AC36). Trả danh sách giữ lại + số bị loại. */
export function filterProposals(ps: AiProposal[]): { kept: AiProposal[]; removed: AiProposal[] } {
  const kept: AiProposal[] = [];
  const removed: AiProposal[] = [];
  for (const p of ps) {
    const text = `${p.title} ${p.detail}`;
    const bad = FORBIDDEN_TEXT.some((r) => r.test(text)) || (p.action_endpoint ? FORBIDDEN_ENDPOINTS.some((r) => r.test(p.action_endpoint!)) : false) || (AI_FORBIDDEN_ACTIONS as readonly string[]).some((a) => text.includes(a) || (p.action_endpoint ?? "").includes(a));
    (bad ? removed : kept).push(p);
  }
  return { kept, removed };
}

export interface ToolCall {
  tool: string;
  ok: boolean;
  note?: string;
}

/** Sổ gọi công cụ: chỉ công cụ trong danh sách được phép mới "chạy" (chỉ đọc dữ liệu server đã lọc quyền). */
export class ToolLedger {
  calls: ToolCall[] = [];
  denied: string[] = [];
  constructor(private allowed: string[]) {}
  use(tool: string, note?: string): boolean {
    if ((AI_FORBIDDEN_ACTIONS as readonly string[]).includes(tool) || !this.allowed.includes(tool)) {
      this.denied.push(tool);
      return false;
    }
    if (!this.calls.some((c) => c.tool === tool && c.note === note)) this.calls.push({ tool, ok: true, ...(note ? { note } : {}) });
    return true;
  }
}
