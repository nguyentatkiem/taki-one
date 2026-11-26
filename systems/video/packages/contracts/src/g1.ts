/* Hợp đồng API riêng của nhóm g1: Tổng quan, Thương hiệu, Kênh, Cài đặt và vận hành. */
import { z } from 'zod';

export const PERIODS = ['24h', '7d', '30d', '90d'] as const;
export type Period = (typeof PERIODS)[number];
export const PERIOD_LABELS: Record<Period, string> = { '24h': '24 giờ qua', '7d': '7 ngày qua', '30d': '30 ngày qua', '90d': '90 ngày qua' };

export const overviewQuery = z.object({
  brand_id: z.uuid().optional().or(z.literal('')),
  channel_id: z.uuid().optional().or(z.literal('')),
  period: z.enum(PERIODS).default('7d'),
});

/** Một KPI: value null kèm reason khi chưa có dữ liệu; delta chỉ khi kỳ trước có mẫu tương đương. */
export type Kpi<T = number> = {
  value: T | null;
  reason?: string | null;
  delta: number | null;
  delta_reason?: string | null;
  synced_at: string | null;
  coverage: number | null;
  source: string;
};

export type MoneyTotal = { currency: string; amount_minor: number };

export type OverviewResponse = {
  period: Period;
  window: { from: string; to: string };
  kpis: {
    completed_videos: Kpi;
    published_videos: Kpi;
    views: Kpi;
    follower_growth: Kpi;
    cost: Kpi<MoneyTotal[]> & { has_estimate: boolean };
    cost_per_video: Kpi<MoneyTotal[]>;
  };
  trend: { date: string; views: number | null; published: number }[];
  production: { stage: string; label: string; count: number }[];
  production_failed: number;
  decisions: { pending_approvals: number; overdue_approvals: number; new_opportunities: number };
  opportunities: { id: string; title: string; topic: string | null; priority: number | null; burst: number | null; status: string; confidence: string | null; is_demo: boolean }[];
  agents: {
    id: string;
    name: string;
    agent_type: string;
    status: string;
    channels: { id: string; name: string; platform: string }[];
    videos_in_period: number;
    run_success_rate: number | null;
    runs_in_period: number;
    last_error: { run_id: string; message: string; at: string } | null;
    is_demo: boolean;
  }[];
  alerts: { kind: string; title: string; body?: string | null; link: string; severity: string; owner_name?: string | null; at: string }[];
  is_demo: boolean;
};

/* ---------------- Thương hiệu ---------------- */
const optText = (max: number) => z.string().trim().max(max, `Tối đa ${max} ký tự`).optional().nullable();

export const brandBody = z
  .object({
    name: z.string().trim().min(2, 'Tên 2 đến 100 ký tự').max(100, 'Tên 2 đến 100 ký tự'),
    audience: optText(500),
    positioning: optText(1000),
    products: optText(1000),
    voice: optText(300),
    topics: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
    cta: optText(300),
    documents: z.array(z.object({ name: z.string().trim().min(1).max(200), url: z.string().trim().max(1000).optional().nullable(), asset_id: z.uuid().optional().nullable() })).max(50).default([]),
    content_rules: optText(4000),
    manager_user_id: z.uuid().optional().nullable(),
    logo_url: optText(1000),
    status: z.enum(['draft', 'active']).default('draft'),
  })
  .superRefine((b, ctx) => {
    if (b.status === 'active') {
      if (!b.audience?.trim()) ctx.addIssue({ code: 'custom', path: ['audience'], message: 'Cần đối tượng mục tiêu để kích hoạt' });
      if (!b.voice?.trim()) ctx.addIssue({ code: 'custom', path: ['voice'], message: 'Cần giọng văn để kích hoạt' });
    }
  });
export type BrandBody = z.infer<typeof brandBody>;

export const brandPatch = z.object({
  expected_revision: z.number().int(),
  data: z.object({
    name: z.string().trim().min(2, 'Tên 2 đến 100 ký tự').max(100, 'Tên 2 đến 100 ký tự').optional(),
    audience: optText(500),
    positioning: optText(1000),
    products: optText(1000),
    voice: optText(300),
    topics: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
    cta: optText(300),
    documents: z.array(z.object({ name: z.string().trim().min(1).max(200), url: z.string().trim().max(1000).optional().nullable(), asset_id: z.uuid().optional().nullable() })).max(50).optional(),
    content_rules: optText(4000),
    manager_user_id: z.uuid().optional().nullable(),
    logo_url: optText(1000),
    status: z.enum(['draft', 'active']).optional(),
  }),
});

export const brandListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['draft', 'active', 'archived', 'all']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().optional(),
});

/* ---------------- Kênh ---------------- */
export const pillarSchema = z.object({
  name: z.string().trim().min(1, 'Nhập tên trụ cột').max(80),
  description: z.string().trim().max(500).optional().nullable(),
  share: z.number().min(0).max(100).optional().nullable(),
  active: z.boolean().default(true),
});

export const contentPlanSchema = z
  .object({
    pillars: z.array(pillarSchema).max(12).default([]),
    funnel: z.object({ awareness: z.number().min(0).max(100), nurture: z.number().min(0).max(100), conversion: z.number().min(0).max(100) }).default({ awareness: 50, nurture: 30, conversion: 20 }),
    frequency_per_week: z.number().int().min(0).max(100).default(0),
    preferred_hours: z.array(z.string().regex(/^\d{2}:\d{2}$/, 'Giờ dạng HH:mm')).max(12).default([]),
    style_id: z.uuid().optional().nullable(),
    goals: z
      .object({
        followers_target: z.number().int().min(0).optional().nullable(),
        views_target: z.number().int().min(0).optional().nullable(),
        engagement_rate_target: z.number().min(0).max(100).optional().nullable(),
        videos_target: z.number().int().min(0).optional().nullable(),
        window_days: z.number().int().min(1).max(365).default(30),
      })
      .default({ window_days: 30 }),
  })
  .superRefine((p, ctx) => {
    const sum = p.funnel.awareness + p.funnel.nurture + p.funnel.conversion;
    if (Math.round(sum) !== 100) ctx.addIssue({ code: 'custom', path: ['funnel'], message: `Tổng tỉ lệ phễu phải bằng 100% (hiện ${sum}%)` });
    const shares = p.pillars.filter((x) => x.share != null).reduce((s, x) => s + (x.share ?? 0), 0);
    if (p.pillars.some((x) => x.share != null) && Math.round(shares) !== 100) ctx.addIssue({ code: 'custom', path: ['pillars'], message: `Tổng tỉ lệ trụ cột phải bằng 100% (hiện ${shares}%)` });
  });
export type ContentPlan = z.infer<typeof contentPlanSchema>;

export const channelBody = z.object({
  brand_id: z.uuid({ message: 'Chọn thương hiệu' }),
  platform: z.enum(['tiktok', 'facebook']),
  name: z.string().trim().min(2, 'Tên 2 đến 100 ký tự').max(100),
  handle: z.string().trim().max(100).optional().nullable(),
  external_id: z.string().trim().max(200).optional().nullable(),
  language: z.string().trim().min(2).max(10).default('vi'),
  timezone: z.string().trim().min(3).default('Asia/Ho_Chi_Minh'),
  audience: optText(500),
  goal: optText(1000),
  content_plan: contentPlanSchema.optional(),
  connection_id: z.uuid().optional().nullable(),
});

export const channelPatch = z.object({
  expected_revision: z.number().int(),
  data: z.object({
    name: z.string().trim().min(2, 'Tên 2 đến 100 ký tự').max(100).optional(),
    handle: z.string().trim().max(100).optional().nullable(),
    external_id: z.string().trim().max(200).optional().nullable(),
    language: z.string().trim().min(2).max(10).optional(),
    timezone: z.string().trim().min(3).optional(),
    audience: optText(500),
    goal: optText(1000),
    content_plan: contentPlanSchema.optional(),
    connection_id: z.uuid().optional().nullable(),
    brand_id: z.uuid().optional(),
  }),
});

export const channelListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  brand_id: z.uuid().optional().or(z.literal('')),
  platform: z.enum(['tiktok', 'facebook']).optional().or(z.literal('')),
  status: z.enum(['active', 'disconnected', 'archived', 'all']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().optional(),
});

export const assignmentBody = z.object({
  agent_id: z.uuid({ message: 'Chọn agent' }),
  task_type: z.string().trim().max(60).optional().nullable(),
  topic: z.string().trim().max(120).optional().nullable(),
});

/* ---------------- Cài đặt ---------------- */
export const GRANTABLE = ['brands.manage', 'autopublish.manage', 'connections.manage'] as const;

export const memberCreate = z.object({
  email: z.email({ message: 'Email không hợp lệ' }),
  name: z.string().trim().min(2, 'Nhập họ tên').max(100),
  role: z.enum(['owner', 'manager', 'operator', 'reviewer', 'viewer']),
  channel_scope: z.array(z.uuid()).nullable().default(null),
  grants: z.array(z.enum(GRANTABLE)).default([]),
});

export const memberPatch = z.object({
  expected_revision: z.number().int(),
  role: z.enum(['owner', 'manager', 'operator', 'reviewer', 'viewer']).optional(),
  channel_scope: z.array(z.uuid()).nullable().optional(),
  grants: z.array(z.enum(GRANTABLE)).optional(),
});

export const connectionCreate = z.object({
  provider: z.string().trim().min(2).max(60),
  account_label: z.string().trim().max(200).optional().nullable(),
});

export const budgetBody = z.object({
  scope_type: z.enum(['workspace', 'agent']),
  scope_id: z.uuid().nullable().default(null),
  period: z.enum(['daily', 'monthly', 'total']),
  limit_minor: z.number().int().min(0, 'Hạn mức không âm'),
  currency: z.string().length(3).default('VND'),
  expected_revision: z.number().int().optional(),
});

export const policyBody = z.object({
  enabled: z.boolean(),
  daily_limit: z.number().int().min(0).max(50),
  reschedule_window_minutes: z.number().int().min(0).max(1440),
  conditions: z.object({ require_qa_pass: z.boolean().default(true), allowed_hours: z.array(z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/)).default([]) }).default({ require_qa_pass: true, allowed_hours: [] }),
  expected_revision: z.number().int().optional(),
});

export const emergencyBody = z.object({
  active: z.boolean(),
  reason: z.string().trim().min(3, 'Nhập lý do (ít nhất 3 ký tự)').max(500),
});

export const auditQuery = z.object({
  entity_type: z.string().max(60).optional(),
  entity_id: z.uuid().optional(),
  action: z.string().max(80).optional(),
  actor_id: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().optional(),
});

export const RECONNECT_GUIDE = 'Quyền truy cập hết hạn hoặc bị thu hồi. Người quản lý kết nối cần cấp lại quyền tại nền tảng, rồi bấm Kiểm tra để xác minh từng chức năng.';
