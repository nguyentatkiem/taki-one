import { z } from 'zod';

/**
 * Cấu hình agent (đặc tả mục 10). Thiếu người nhận sự cố hoặc công cụ bắt buộc thì không cho kích hoạt.
 * Mỗi lần lưu tạo AgentConfigVersion mới; run chụp đúng phiên bản đang dùng.
 */
export const AGENT_MODES = ['guided', 'auto_production', 'policy_publish'] as const;

export const triggerSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('manual') }),
  z.object({ type: z.literal('schedule'), cron: z.string().min(5, 'Biểu thức lịch không hợp lệ'), description: z.string().optional() }),
  z.object({ type: z.literal('opportunity'), min_priority: z.number().min(0).max(100).default(60) }),
]);

export const agentConfigSchema = z.object({
  name: z.string().trim().min(2, 'Tên 2 đến 100 ký tự').max(100),
  agent_type: z.string().min(2),
  mode: z.enum(AGENT_MODES).default('guided'),
  goal: z.string().trim().min(5, 'Mô tả mục tiêu ít nhất 5 ký tự').max(2000),
  knowledge_refs: z.array(z.string()).default([]),          // asset id hoặc URL tài liệu
  skill_version_ids: z.array(z.uuid()).default([]),
  style_version_id: z.uuid().nullable().default(null),
  workflow_version_id: z.uuid().nullable().default(null),
  target_channels: z.array(z.uuid()).default([]),
  trigger: triggerSchema.default({ type: 'manual' }),
  timezone: z.string().default('Asia/Ho_Chi_Minh'),
  concurrency_limit: z.number().int().min(1).max(20).default(1),
  daily_budget: z.object({ amount_minor: z.number().int().min(0), currency: z.string().length(3) }).nullable().default(null),
  per_task_budget: z.object({ amount_minor: z.number().int().min(0), currency: z.string().length(3) }).nullable().default(null),
  approval_policy: z.object({
    gates: z.array(z.enum(['idea', 'video', 'publication'])).default(['video']),
    reviewer_ids: z.array(z.uuid()).default([]),
    sla_hours: z.number().int().min(1).max(168).default(24),
  }).default({ gates: ['video'], reviewer_ids: [], sla_hours: 24 }),
  retry_policy: z.object({ max_retries: z.number().int().min(0).max(5).default(2), backoff: z.enum(['exponential', 'fixed']).default('exponential') }).default({ max_retries: 2, backoff: 'exponential' }),
  escalation_owner: z.uuid().nullable().default(null),
});
export type AgentConfig = z.infer<typeof agentConfigSchema>;

/** Điều kiện kích hoạt: trả danh sách lý do chặn (rỗng = được kích hoạt). */
export function activationBlockers(cfg: Partial<AgentConfig>, availableCapabilities: string[], requiredCapabilities: string[]): string[] {
  const out: string[] = [];
  if (!cfg.escalation_owner) out.push('Thiếu người nhận sự cố (escalation_owner)');
  if (!cfg.target_channels?.length) out.push('Chưa chọn kênh đích');
  if (!cfg.workflow_version_id) out.push('Chưa chọn workflow');
  const missing = requiredCapabilities.filter((c) => !availableCapabilities.includes(c));
  if (missing.length) out.push(`Thiếu công cụ bắt buộc: ${missing.join(', ')}`);
  return out;
}
