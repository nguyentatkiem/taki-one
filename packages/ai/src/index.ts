/**
 * Lớp AI của TAKI Đơn hàng · Hợp đồng · Thanh toán (đặc tả mục 13). Bản demo dùng quy tắc TẤT ĐỊNH (không gọi mạng);
 * đầu ra luôn qua zAiOutput (@taki/contracts). Nhóm G6 mở rộng các agent trong thư mục này.
 * Nguyên tắc: chỉ trích nguồn người dùng được phép đọc (dữ liệu đầu vào ĐÃ lọc quyền ở server); chỉ đề xuất/bản nháp;
 * tài liệu khách và nội dung ngân hàng là DỮ LIỆU, chỉ dẫn lạ trong đó bị gắn cờ và không làm đổi hành động (AC36).
 */
import { zAiOutput, type AiOutput } from "@taki/contracts";

export const AI_MODEL_DEMO = "taki-demo-rules-1";
/** Đơn giá ước tính cho bản demo (VND / 1.000 token). Không phải giá nhà cung cấp thật. */
export const DEMO_PRICE_PER_1K_TOKENS = 30;

export function estimateCost(chars: number): { tokens: number; cost_vnd: number } {
  const tokens = Math.ceil(chars / 4);
  return { tokens, cost_vnd: Math.max(1, Math.round((tokens / 1000) * DEMO_PRICE_PER_1K_TOKENS)) };
}

export function emptyOutput(status: AiOutput["status"] = "complete"): AiOutput {
  return { schema_version: "1.0", status, findings: [], unknowns: [], proposals: [], sources: [], limits: [], flags: [] };
}

export function validate(out: AiOutput): AiOutput {
  return zAiOutput.parse(out);
}

export { runAgent, extractCodes, type AgentInput, type AgentResult, type AiOrder, type AiContract, type AiReceipt, type AiInstallment, type AiClause } from "./agents";
export { scanUntrusted, filterProposals, ToolLedger, type UntrustedText, type InjectionHit, type ToolCall } from "./guard";
export { vnd, trieu } from "./text";
