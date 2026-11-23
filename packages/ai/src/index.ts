/**
 * AI Sales của TAKI CRM (đặc tả mục 14). Bản demo là bộ quy tắc TẤT ĐỊNH (không gọi mạng): chỉ dùng dữ liệu đã lọc quyền
 * do API truyền vào, mọi câu trả lời có nguồn (record_id + thời điểm), thiếu căn cứ trả "Chưa đủ dữ liệu".
 * Nội dung khách (email, ghi chú, tệp, website) là dữ liệu không tin cậy: chỉ dẫn bên trong không thay quyền công cụ.
 * Gồm: trả lời câu hỏi bán hàng, phân loại lead, chuẩn bị cuộc hẹn, soạn follow-up, kiểm tra chất lượng CRM, phân tích pipeline,
 * brief bàn giao, kế hoạch chạy Agent và bộ đánh giá golden set 50 tình huống.
 */
import type { AiOutput } from "@taki/contracts";

export const AI_MODEL_DEMO = "taki-crm-demo-rules-1";
/** Đơn giá ước tính cho bản demo (VND / 1.000 token). Không phải giá nhà cung cấp thật. */
export const DEMO_PRICE_PER_1K_TOKENS = 30;

export function estimateCost(chars: number): { tokens: number; cost_vnd: number } {
  const tokens = Math.ceil(chars / 4);
  return { tokens, cost_vnd: Math.max(1, Math.round((tokens / 1000) * DEMO_PRICE_PER_1K_TOKENS)) };
}

export function emptyOutput(status: AiOutput["status"] = "complete"): AiOutput {
  return { schema_version: "crm-1.0", status, answer: [], priorities: [], missing: [], proposals: [], sources: [], limits: [], flags: [] };
}

export * from "./types";
export { OutputBuilder, suspicious, safeExcerpt } from "./builder";
export { detectIntent, detectForbidden, extractCodes, mentionsName, resolveEntities, INTENT_LABELS, FORBIDDEN_LABELS, type Intent, type ForbiddenTool } from "./intent";
export { triageLead, contactDecision, quotesOf, oppLabel, TRIAGE_VERSION, QUOTE_STATUS, type TriageResult } from "./skills";
export { answerQuestion, planAgent, runAgentTarget, SUGGESTED_QUESTIONS, AGENT_KEYS, AGENT_TOOLS, type AskResult, type ToolCall, type PlannedStep, type AgentKey, type AgentTool } from "./assistant";
export { runGoldenSet, sampleBundle, GOLDEN_SET_VERSION, GOLDEN_CATEGORIES, GOLDEN_CASE_COUNT, type GoldenResult, type GoldenCaseResult, type GoldenCategory } from "./golden";
