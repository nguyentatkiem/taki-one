import { z } from 'zod';

/* Hợp đồng API nhóm G5: duyệt (S18, S19) và lịch, bản đăng (S20). */

export const PUBLISH_MIN_GAP_MINUTES = 60;
export const DECISIONS = ['approved', 'changes_requested', 'rejected'] as const;
export type Decision = (typeof DECISIONS)[number];

const reasonRule = (d: { decision: string; reason?: string | null }) => d.decision === 'approved' || (d.reason ?? '').trim().length >= 3;
const reasonMsg = { message: 'Từ chối hoặc yêu cầu sửa phải có lý do (ít nhất 3 ký tự)', path: ['reason'] };

export const decideBody = z
  .object({
    decision: z.enum(DECISIONS, { message: 'Quyết định không hợp lệ' }),
    reason: z.string().trim().max(2000).optional().nullable(),
    payload_hash: z.string().min(16, 'Thiếu mã nội dung đang xem (payload_hash)'),
  })
  .refine(reasonRule, reasonMsg);
export type DecideBody = z.infer<typeof decideBody>;

export const bulkDecideBody = z
  .object({
    decision: z.enum(DECISIONS),
    reason: z.string().trim().max(2000).optional().nullable(),
    items: z.array(z.object({ approval_id: z.uuid(), payload_hash: z.string().min(16) })).min(1, 'Chọn ít nhất một mục').max(100, 'Tối đa 100 mục mỗi lần'),
  })
  .refine(reasonRule, reasonMsg);

export const approvalsQuery = z.object({
  gate: z.enum(['idea', 'video', 'publication']).optional(),
  reviewer_id: z.uuid().optional(),
  channel_id: z.uuid().optional(),
  brand_id: z.uuid().optional(),
  decision: z.enum(['pending', 'approved', 'changes_requested', 'rejected', 'invalidated', 'all']).default('pending'),
  overdue: z.enum(['1', '0']).optional(),
  min_age_hours: z.coerce.number().min(0).max(24 * 90).optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(['oldest', 'newest']).default('oldest'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const payloadPatchBody = z.object({
  caption: z.string().max(5000).nullable().optional(),
  thumbnail_key: z.string().max(500).nullable().optional(),
});

const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/, 'Giờ địa phương dạng YYYY-MM-DDTHH:mm');

export const createPublicationBody = z
  .object({
    video_version_id: z.uuid({ message: 'Chọn phiên bản video' }),
    channel_id: z.uuid({ message: 'Chọn kênh đăng' }),
    caption: z.string().max(5000).nullable().optional(),
    thumbnail_key: z.string().max(500).nullable().optional(),
    mode: z.enum(['direct', 'manual']).default('manual'),
    /** giờ địa phương theo múi giờ kênh */
    scheduled_local: localDateTime.optional().nullable(),
    /** hoặc thời điểm UTC ISO */
    scheduled_at: z.iso.datetime({ offset: true, message: 'Thời điểm không hợp lệ' }).optional().nullable(),
  });

export const patchPublicationBody = z.object({
  expected_revision: z.number().int().min(1),
  scheduled_local: localDateTime.optional().nullable(),
  scheduled_at: z.iso.datetime({ offset: true }).optional().nullable(),
  caption: z.string().max(5000).nullable().optional(),
  thumbnail_key: z.string().max(500).nullable().optional(),
  channel_id: z.uuid().optional(),
  mode: z.enum(['direct', 'manual']).optional(),
});

export const publicationsQuery = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  channel_id: z.uuid().optional(),
  brand_id: z.uuid().optional(),
  status: z.string().max(200).optional(), // nhiều trạng thái cách nhau dấu phẩy
  video_id: z.uuid().optional(),
  video_version_id: z.uuid().optional(),
  /** múi giờ hiển thị (không đổi dữ liệu UTC) */
  tz: z.string().max(64).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

export const confirmManualBody = z.object({
  url: z.url({ message: 'Nhập đường dẫn bài đã đăng (http/https)' }).refine((u) => /^https?:\/\//i.test(u), 'Chỉ nhận đường dẫn http/https'),
  published_at: z.iso.datetime({ offset: true }).optional().nullable(),
});

export type ApprovalListItem = {
  id: string;
  gate: 'idea' | 'video' | 'publication';
  subject_type: string;
  subject_id: string;
  decision: string;
  reason: string | null;
  payload_hash: string;
  reviewer: { id: string; name: string } | null;
  decided_by: { id: string; name: string } | null;
  due_at: string | null;
  decided_at: string | null;
  created_at: string;
  wait_ms: number;
  overdue: boolean;
  is_demo: boolean;
  video: { id: string; title: string; code: string; thumbnail_url: string | null; duration_ms: number | null } | null;
  version: { id: string; version_number: number; status: string; qa: { status: 'pass' | 'warn' | 'fail' | 'unknown'; blockers: number; warnings: number } } | null;
  channel: { id: string; name: string; platform: string } | null;
  publication_id: string | null;
};

export type PublicationItem = {
  id: string;
  status: string;
  mode: 'direct' | 'manual';
  revision: number;
  scheduled_at: string | null;
  scheduled_local: string | null;  // theo múi giờ kênh
  display_local: string | null;    // theo múi giờ hiển thị (tz)
  channel: { id: string; name: string; platform: string; timezone: string };
  video: { id: string; title: string; code: string; thumbnail_url: string | null };
  version: { id: string; version_number: number; status: string; is_current: boolean };
  caption: string | null;
  effective_caption: string | null;
  approval: { id: string | null; decision: string | null; gate: string | null; effective: boolean; pending_id: string | null };
  external_url: string | null;
  external_post_id: string | null;
  published_at: string | null;
  confirmed_method: string | null;
  blocked_reason: string | null;
  last_error: any;
  is_demo: boolean;
  blockers: { code: string; message: string }[];
};
