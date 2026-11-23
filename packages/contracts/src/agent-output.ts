/**
 * Đầu ra có cấu trúc của AI Agent giao dịch (đặc tả mục 13). Mỗi kết luận có nguồn (record id + thời điểm nguồn)
 * người dùng được phép mở; hành động chỉ là đề xuất/bản nháp, người có quyền xác nhận qua cùng API nghiệp vụ.
 * Điểm tin cậy AI KHÔNG phải bằng chứng thanh toán hay kết luận pháp lý.
 */
import { z } from "zod";

export const AI_AGENTS = {
  order_check: "Agent kiểm tra đơn",
  contract_compare: "Agent so sánh hợp đồng",
  reconcile_suggest: "Agent gợi ý đối soát",
  collections: "Agent thu nợ",
  handoff_check: "Agent kiểm tra bàn giao",
  assistant: "Trợ lý giao dịch"
} as const;
export type AiAgentKey = keyof typeof AI_AGENTS;

export const zAiSource = z.strictObject({
  kind: z.enum(["order", "contract_version", "receipt", "allocation", "refund", "installment", "payment_request", "adjustment", "approval", "invoice", "fulfillment", "document", "transaction", "dispute"]),
  id: z.string().min(1).max(120),
  code: z.string().max(60).nullable(),
  label: z.string().min(1).max(300),
  as_of: z.string().max(40).nullable(),
  link: z.string().max(400).nullable()
});

export const zAiProposal = z.strictObject({
  kind: z.enum(["reminder_draft", "allocation_candidate", "match_candidate", "checklist_item", "clause_note", "order_fix", "task_note"]),
  title: z.string().min(1).max(300),
  detail: z.string().max(1000),
  record_ids: z.array(z.string().max(120)).max(20),
  confirm_by: z.string().max(120),
  /** Hành động nghiệp vụ sẽ gọi khi người dùng xác nhận (cùng API + quyền như người dùng). Null = chỉ để đọc. */
  action_endpoint: z.string().max(200).nullable()
});

export const zAiOutput = z.strictObject({
  schema_version: z.literal("1.0"),
  status: z.enum(["complete", "insufficient_data", "conflict", "blocked"]),
  findings: z.array(z.strictObject({ text: z.string().min(1), source_ids: z.array(z.string()).min(1), severity: z.enum(["info", "warning", "critical"]) })),
  unknowns: z.array(z.string()),
  proposals: z.array(zAiProposal),
  sources: z.array(zAiSource),
  limits: z.array(z.string()),
  flags: z.array(z.string())
});

export type AiOutput = z.infer<typeof zAiOutput>;
export type AiSource = z.infer<typeof zAiSource>;
export type AiProposal = z.infer<typeof zAiProposal>;
