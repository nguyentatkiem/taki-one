import { z } from 'zod';

/* Hợp đồng API của nhóm G4: Xưởng sản xuất (S16) và Hồ sơ video (S17). */

export const PRODUCTION_STAGES = ['idea', 'script', 'assets', 'generating', 'editing', 'checking', 'awaiting_review'] as const;
export const ALL_VIDEO_STAGES = [...PRODUCTION_STAGES, 'done'] as const;

const trimmed = (min: number, max: number, msg: string) => z.string().trim().min(min, msg).max(max, msg);

export const videoBriefSchema = z
  .object({
    topic: z.string().trim().max(300).optional(),
    audience: z.string().trim().max(500).optional(),
    key_message: z.string().trim().max(1000).optional(),
    cta: z.string().trim().max(300).optional(),
    notes: z.string().trim().max(3000).optional(),
    title: z.string().trim().max(200).optional(),
  })
  .partial();

export const createVideoBody = z.object({
  title: trimmed(2, 200, 'Tiêu đề 2 đến 200 ký tự'),
  channel_id: z.uuid({ message: 'Chọn kênh' }),
  agent_id: z.uuid().nullable().optional(),
  opportunity_id: z.uuid().nullable().optional(),
  goal: z.string().trim().max(2000).nullable().optional(),
  brief: videoBriefSchema.default({}),
  variants: z.coerce.number().int().min(1, 'Ít nhất 1 biến thể').max(10, 'Tối đa 10 biến thể').default(1),
  start: z.boolean().default(false),
});
export type CreateVideoBody = z.infer<typeof createVideoBody>;

export const updateVideoBody = z.object({
  title: trimmed(2, 200, 'Tiêu đề 2 đến 200 ký tự').optional(),
  goal: z.string().trim().max(2000).nullable().optional(),
  brief: videoBriefSchema.optional(),
  expected_revision: z.number().int(),
});

export const videoScriptSceneInput = z.object({
  dialogue: trimmed(1, 600, 'Lời thoại 1 đến 600 ký tự'),
  visual_prompt: z.string().trim().max(1000).default(''),
  duration_s: z.number().min(1).max(120).nullable().optional(),
});

export const videoScriptBody = z.object({
  hook: z.string().trim().max(300).optional(),
  scenes: z.array(videoScriptSceneInput).min(1, 'Cần ít nhất 1 cảnh').max(12, 'Tối đa 12 cảnh'),
  cta: z.string().trim().max(300).optional(),
  caption: z.string().trim().max(2200).optional(),
});
export type VideoScriptBody = z.infer<typeof videoScriptBody>;

export const videoRegenerateSceneBody = z.object({
  dialogue: z.string().trim().min(1).max(600).optional(),
  prompt: z.string().trim().max(1000).optional(),
  duration_s: z.number().min(1).max(120).optional(),
});

export const videoStageBody = z.object({ to: z.enum(ALL_VIDEO_STAGES) });

export const videoStartRunBody = z.object({ agent_id: z.uuid().nullable().optional() });

export const bulkVideosBody = z.object({
  ids: z.array(z.uuid()).min(1, 'Chọn ít nhất 1 video').max(100, 'Tối đa 100 video mỗi lần'),
  action: z.enum(['archive', 'assign_agent', 'run']),
  agent_id: z.uuid().nullable().optional(),
});

export const videoCommentBody = z.object({
  body: trimmed(1, 2000, 'Nhận xét 1 đến 2000 ký tự'),
  timecode_ms: z.number().int().min(0).nullable().default(null),
});

export type VideoCard = {
  id: string;
  code: string;
  title: string;
  stage: string;
  exec_state: 'idle' | 'running' | 'failed' | 'paused';
  is_demo: boolean;
  channel: { id: string | null; name: string | null; platform: string | null };
  agent: { id: string | null; name: string | null };
  version: { id: string | null; number: number | null; status: string | null; duration_ms: number | null; qa_blockers: number };
  run: { id: string | null; status: string | null; kind: string | null; done: number; total: number };
  cost: { currency: string; amount_minor: number }[];
  thumbnail_url: string | null;
  updated_at: string;
  revision: number;
};

export type ProductionBoard = {
  kpis: {
    in_production: number;
    completed: { value: number; previous: number | null };
    processing: number;
    failing: number;
    cost: { currency: string; amount_minor: number; previous: number | null }[];
    period: string;
  };
  columns: { stage: string; label: string; count: number; cost: { currency: string; amount_minor: number }[]; items: VideoCard[] }[];
};
