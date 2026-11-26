/**
 * Đầu ra có cấu trúc của AI Sales (đặc tả mục 14): mọi kết luận có source_record_id + thời điểm dữ liệu, phần còn thiếu,
 * đề xuất hành động là BẢN NHÁP chờ người xác nhận. Server parse bằng schema strict và kiểm tra lại nguồn/quyền.
 */
import { z } from "zod";

export const zAiSource = z.strictObject({
  record_type: z.enum(["lead", "customer", "contact", "account", "opportunity", "quote", "activity", "message", "product", "payment", "handoff", "report"]),
  record_id: z.string().min(1).max(120),
  label: z.string().min(1).max(300),
  as_of: z.string().max(40).nullable(),
  link: z.string().max(400).nullable()
});

export const zAiProposal = z.strictObject({
  kind: z.enum(["follow_up_draft", "task_draft", "note_draft", "summary_draft", "call_plan"]),
  title: z.string().min(1).max(300),
  target_type: z.string().max(40).nullable(),
  target_id: z.string().max(120).nullable(),
  channel: z.string().max(40).nullable(),
  body: z.string().max(4000).nullable(),
  due_at: z.string().max(40).nullable(),
  reason: z.string().max(500),
  needs_confirmation: z.array(z.string().max(200)).max(10),
  source_ids: z.array(z.string().max(120)).max(20)
});

export const zAiOutput = z.strictObject({
  schema_version: z.literal("crm-1.0"),
  status: z.enum(["complete", "insufficient_data", "blocked"]),
  answer: z.array(z.strictObject({ text: z.string().min(1), source_ids: z.array(z.string()).min(1) })),
  priorities: z.array(z.strictObject({ record_type: z.string(), record_id: z.string(), label: z.string(), reason: z.string(), source_ids: z.array(z.string()).min(1) })),
  missing: z.array(z.string()),
  proposals: z.array(zAiProposal),
  sources: z.array(zAiSource),
  limits: z.array(z.string()),
  flags: z.array(z.string())
});

export type AiOutput = z.infer<typeof zAiOutput>;
export type AiSource = z.infer<typeof zAiSource>;
export type AiProposal = z.infer<typeof zAiProposal>;
