import { z } from 'zod';
import { CAPABILITIES } from './core';

/* Hợp đồng API nhóm G3: skill (S09, S10), phong cách (S11, S12), agent (S13, S14), lần chạy (S15). */

export const SKILL_TYPES = ['analysis', 'script', 'prompt', 'media', 'edit', 'qa', 'measure'] as const;
export type SkillType = (typeof SKILL_TYPES)[number];

export const skillCheckSchema = z.object({
  type: z.enum(['required_keys', 'contains', 'not_contains', 'regex', 'max_length', 'min_items']),
  path: z.string().max(200).optional(),
  value: z.union([z.string(), z.number(), z.array(z.string())]).optional(),
});
export type SkillCheck = z.infer<typeof skillCheckSchema>;

export const skillTestCaseSchema = z.object({
  id: z.string().min(1).max(60),
  name: z.string().trim().min(1, 'Nhập tên mẫu thử').max(200),
  required: z.boolean().default(true),
  input: z.record(z.string(), z.unknown()).default({}),
  /** đầu ra mong đợi (so khớp theo schema và các kiểm tra) */
  expected: z.record(z.string(), z.unknown()).nullable().optional(),
  /** đầu ra cố định do người soạn cung cấp để kiểm tra hợp đồng mà không gọi nhà cung cấp */
  fixture_output: z.record(z.string(), z.unknown()).nullable().optional(),
  checks: z.array(skillCheckSchema).default([]),
});
export type SkillTestCase = z.infer<typeof skillTestCaseSchema>;

export const decisionRuleSchema = z.object({ when: z.string().max(500), then: z.string().max(1000), stop: z.boolean().optional() });

export const qualityRubricSchema = z.object({
  criteria: z.array(z.object({ key: z.string().min(1).max(60), label: z.string().max(200), weight: z.number().min(0).max(100).default(1) })).default([]),
  blocking: z.array(z.string().max(300)).default([]),
  pass_threshold: z.number().min(0).max(100).default(70),
});

export const skillVersionBody = z.object({
  input_schema: z.record(z.string(), z.unknown()).optional(),
  output_schema: z.record(z.string(), z.unknown()).optional(),
  instructions: z.string().max(20000).optional(),
  decision_rules: z.array(decisionRuleSchema).optional(),
  required_capabilities: z.array(z.enum(CAPABILITIES)).optional(),
  quality_rubric: qualityRubricSchema.optional(),
  test_cases: z.array(skillTestCaseSchema).max(50).optional(),
  sources: z.array(z.object({ type: z.enum(['text', 'url', 'document', 'video']), ref: z.string().max(2000), note: z.string().max(500).optional() })).optional(),
  change_note: z.string().max(1000).optional(),
});

export const createSkillBody = skillVersionBody.extend({
  name: z.string().trim().min(2, 'Tên 2 đến 100 ký tự').max(100),
  type: z.enum(SKILL_TYPES, { message: 'Chọn loại skill' }),
  description: z.string().max(2000).optional(),
});

export const patchSkillVersionBody = skillVersionBody.extend({
  expected_revision: z.number().int(),
  name: z.string().trim().min(2).max(100).optional(),
  description: z.string().max(2000).optional(),
});

export const extractSkillBody = z.object({
  source_type: z.enum(['text', 'url', 'document']),
  content: z.string().max(60000).optional(),
  url: z.string().max(2000).optional(),
  asset_id: z.uuid().optional(),
  goal: z.string().max(2000).optional(),
  /** nội dung người dùng đã chỉnh: luôn được trả lại nếu bóc tách lỗi */
  draft: z.record(z.string(), z.unknown()).optional(),
});

/* ---------------- Phong cách ---------------- */
export const createStyleBody = z.object({
  name: z.string().trim().min(2, 'Tên 2 đến 100 ký tự').max(100),
  video_type: z.string().max(60).optional(),
  brand_id: z.uuid().nullable().optional(),
  description: z.string().max(2000).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export const patchStyleVersionBody = z.object({
  expected_revision: z.number().int(),
  config: z.record(z.string(), z.unknown()).optional(),
  locked_fields: z.array(z.string().max(100)).max(200).optional(),
  change_note: z.string().max(1000).optional(),
  version_label: z.string().max(20).optional(),
  style: z.object({ name: z.string().trim().min(2).max(100).optional(), video_type: z.string().max(60).optional(), description: z.string().max(2000).optional(), thumbnail_url: z.string().max(1000).nullable().optional() }).optional(),
});

export const configLayerBody = z.object({
  values: z.record(z.string(), z.unknown()),
  locked_fields: z.array(z.string().max(100)).default([]),
  expected_revision: z.number().int().nullable().optional(),
});

/** Font hiển thị tốt tiếng Việt (có đủ dấu); Arial Black thiếu glyph tiếng Việt nên không nằm trong danh sách. */
export const VIETNAMESE_FONTS = ['Inter', 'Montserrat', 'Be Vietnam Pro', 'Roboto', 'Arial', 'Arial Bold', 'Noto Sans', 'Lexend', 'Nunito', 'Open Sans', 'Source Sans 3', 'Mulish', 'Quicksand', 'Lora', 'Playfair Display'] as const;

/* ---------------- Agent ---------------- */
export const createAgentBody = z.object({
  name: z.string().trim().min(2, 'Tên 2 đến 100 ký tự').max(100),
  agent_type: z.string().min(2, 'Chọn loại agent'),
  description: z.string().max(2000).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export const putAgentConfigBody = z.object({
  config: z.record(z.string(), z.unknown()),
  change_note: z.string().max(1000).optional(),
  expected_revision: z.number().int(),
  /** lưu nháp: cho phép cấu hình chưa đủ trường, chưa thể kích hoạt */
  draft: z.boolean().default(false),
});

export const createAgentTypeBody = z.object({
  key: z.string().trim().regex(/^[a-z][a-z0-9_]{2,40}$/, 'Khoá chỉ gồm chữ thường, số, gạch dưới (3 đến 41 ký tự)'),
  name: z.string().trim().min(2).max(100),
  description: z.string().max(1000).optional(),
  config_schema: z.record(z.string(), z.unknown()).default({}),
  required_capabilities: z.array(z.enum(CAPABILITIES)).default([]),
  default_workflow_key: z.string().min(3).max(100),
});

export const agentRunBody = z.object({
  task_id: z.uuid().nullable().optional(),
  video_id: z.uuid().nullable().optional(),
  channel_id: z.uuid().nullable().optional(),
  brief: z.record(z.string(), z.unknown()).nullable().optional(),
});

export type AgentListItem = {
  id: string;
  name: string;
  agent_type: string;
  status: string;
  mode: string;
  is_demo: boolean;
  channels: { id: string; name: string; platform: string }[];
  task_count: number;
  video_count: number;
  active_runs: number;
  last_error: string | null;
  last_run_at: string | null;
  cost: { currency: string; actual: number }[];
  config_version: number | null;
};
