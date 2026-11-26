/**
 * Đầu ra có cấu trúc của trợ lý AI (đặc tả mục 13). Mọi kết luận có nguồn người dùng được phép mở;
 * hành động là đề xuất nháp, người dùng xác nhận mới thực thi. Server parse bằng schema strict và kiểm tra lại nguồn/quyền.
 */
import { z } from "zod";

export const AI_ACTION_LEVELS = { read: "Chỉ đọc và đề xuất", draft: "Soạn bản nháp", execute_after_confirm: "Thực thi sau xác nhận" } as const;
export type AiActionLevel = keyof typeof AI_ACTION_LEVELS;

export const zAiSource = z.strictObject({
  kind: z.enum(["message", "document", "transcript", "task", "post", "goal"]),
  id: z.string().min(1).max(120),
  label: z.string().min(1).max(300),
  locator: z.string().max(200).nullable(),
  version: z.string().max(40).nullable(),
  link: z.string().max(400).nullable()
});

export const zAiProposal = z.strictObject({
  kind: z.enum(["task_draft", "meeting_draft", "reply_draft", "request_draft", "minutes_item"]),
  title: z.string().min(1).max(300),
  assignee_member_id: z.string().max(80).nullable(),
  assignee_label: z.string().max(120).nullable(),
  due_at: z.string().max(40).nullable(),
  due_reason: z.string().max(300).nullable(),
  criteria: z.array(z.string().max(500)).max(10),
  needs_confirmation: z.array(z.string().max(200)).max(10),
  source_ids: z.array(z.string().max(120)).max(20)
});

export const zAiOutput = z.strictObject({
  schema_version: z.literal("1.0"),
  status: z.enum(["complete", "insufficient_data", "conflict", "blocked"]),
  summary: z.array(z.strictObject({ text: z.string().min(1), source_ids: z.array(z.string()).min(1) })),
  decisions: z.array(z.strictObject({ text: z.string().min(1), source_ids: z.array(z.string()).min(1) })),
  open_issues: z.array(z.strictObject({ text: z.string().min(1), source_ids: z.array(z.string()) })),
  conflicts: z.array(z.strictObject({ text: z.string().min(1), source_ids: z.array(z.string()).min(2) })),
  proposals: z.array(zAiProposal),
  sources: z.array(zAiSource),
  limits: z.array(z.string()),
  flags: z.array(z.string())
});

export type AiOutput = z.infer<typeof zAiOutput>;
export type AiSource = z.infer<typeof zAiSource>;
export type AiProposal = z.infer<typeof zAiProposal>;
