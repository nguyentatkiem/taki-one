/* Hợp đồng API nhóm G2: Radar thị trường (S04–S06) và Cơ hội viral (S07–S08). */
import { z } from 'zod';
import { RADAR_PLATFORMS } from './core';

/* ============ Chuẩn hoá URL nguồn (đặc tả mục 06) ============ */
export type NormalizedSource = {
  platform: (typeof RADAR_PLATFORMS)[number];
  url: string;            // URL đầy đủ https
  normalized_url: string; // khoá chống trùng
  handle: string | null;
  video_external_id: string | null; // mã video nếu là URL video
};

const HOST_PLATFORM: [RegExp, NormalizedSource['platform']][] = [
  [/(^|\.)tiktok\.com$/, 'tiktok'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.watch)$/, 'facebook'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'],
  [/(^|\.)instagram\.com$/, 'instagram'],
];

const PLATFORM_HOST: Record<string, string> = { tiktok: 'tiktok.com', facebook: 'facebook.com', youtube: 'youtube.com', instagram: 'instagram.com' };

/**
 * Chuẩn hoá URL hoặc @handle: bỏ query/fragment (giữ v= của video), host chữ thường, bỏ www/m,
 * bỏ dấu "/" cuối, đường dẫn chữ thường. Trả null nếu không đọc được.
 */
export function normalizeSourceUrl(input: string, platformHint?: string | null): NormalizedSource | null {
  let raw = (input ?? '').trim();
  if (!raw) return null;
  if (/^@[\w.\-]{2,}$/.test(raw)) {
    const p = platformHint && PLATFORM_HOST[platformHint] ? platformHint : 'tiktok';
    raw = p === 'tiktok' || p === 'youtube' ? `https://${PLATFORM_HOST[p]}/${raw}` : `https://${PLATFORM_HOST[p]}/${raw.slice(1)}`;
  }
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.|mobile\.|web\.)/, '');
  if (!host.includes('.')) return null;
  const platform = HOST_PLATFORM.find(([re]) => re.test(host))?.[1] ?? (platformHint && (RADAR_PLATFORMS as readonly string[]).includes(platformHint) ? (platformHint as NormalizedSource['platform']) : 'other');
  const rawPath = decodeURIComponent(u.pathname).replace(/\/+$/, '');
  let path = rawPath.toLowerCase();
  const keep = new URLSearchParams();
  const v = u.searchParams.get('v');
  if (v && (platform === 'youtube' || platform === 'facebook')) keep.set('v', v);
  const q = keep.toString();
  const handleMatch = /^\/@([\w.\-]+)/.exec(path) ?? (platform === 'facebook' || platform === 'instagram' ? /^\/([\w.\-]+)$/.exec(path) : null);
  const handle = handleMatch ? `@${handleMatch[1]}` : null;
  let vid: string | null = null;
  let m: RegExpExecArray | null;
  if (platform === 'tiktok' && (m = /\/video\/(\d+)/i.exec(rawPath))) vid = m[1];
  else if (platform === 'youtube') vid = v ?? (/^\/(shorts|live)\/([\w-]+)/i.exec(rawPath)?.[2] ?? (host === 'youtu.be' ? rawPath.slice(1) || null : null));
  else if (platform === 'facebook') vid = v ?? (/\/(videos|reel|reels)\/(\d+)/i.exec(rawPath)?.[2] ?? null);
  else if (platform === 'instagram') vid = /^\/(reel|p)\/([\w-]+)/i.exec(rawPath)?.[2] ?? null;
  // Mã video phân biệt hoa thường: URL video giữ nguyên đường dẫn gốc; URL kênh/handle viết thường
  const normalized_url = `https://${host}${vid && !v ? rawPath : path}${q ? `?${q}` : ''}`;
  return { platform, url: `https://${u.hostname.toLowerCase()}${u.pathname}${q ? `?${q}` : ''}`, normalized_url, handle, video_external_id: vid };
}

/* ============ Đối thủ ============ */
export const COMPETITOR_SCHEDULES = ['manual', 'hourly', 'every_6h', 'daily', 'weekly'] as const;
export const SCHEDULE_LABELS: Record<string, string> = { manual: 'Thủ công', hourly: 'Mỗi giờ', every_6h: 'Mỗi 6 giờ', daily: 'Hằng ngày', weekly: 'Hằng tuần' };
export const SCHEDULE_MINUTES: Record<string, number | null> = { manual: null, hourly: 60, every_6h: 360, daily: 1440, weekly: 10080 };

export const SOURCE_STATUS_LABELS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'muted' }> = {
  unverified: { label: 'Chưa xác thực', tone: 'warning' },
  ok: { label: 'Nguồn ổn định', tone: 'success' },
  error: { label: 'Lỗi lấy dữ liệu', tone: 'danger' },
  unsupported: { label: 'Nguồn không hỗ trợ', tone: 'muted' },
  not_connected: { label: 'Chưa kết nối nguồn', tone: 'muted' },
};

export const competitorCreate = z.object({
  url: z.string().trim().min(2, 'Nhập URL hoặc @handle').max(500),
  platform: z.enum(RADAR_PLATFORMS).optional(),
  name: z.string().trim().max(120).optional(),
  niche: z.string().trim().max(80).optional(),
  group_name: z.string().trim().max(80).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  schedule: z.enum(COMPETITOR_SCHEDULES).optional(),
});
export type CompetitorCreate = z.infer<typeof competitorCreate>;

export const competitorImport = z.object({
  lines: z.array(z.string()).min(1, 'Nhập ít nhất một dòng').max(200, 'Tối đa 200 dòng mỗi lần'),
  platform: z.enum(RADAR_PLATFORMS).optional(),
  niche: z.string().trim().max(80).optional(),
  group_name: z.string().trim().max(80).optional(),
  schedule: z.enum(COMPETITOR_SCHEDULES).optional(),
});

export const competitorPatch = z.object({
  expected_revision: z.number().int(),
  name: z.string().trim().max(120).nullable().optional(),
  niche: z.string().trim().max(80).nullable().optional(),
  group_name: z.string().trim().max(80).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  schedule: z.enum(COMPETITOR_SCHEDULES).optional(),
  status: z.enum(['active', 'paused']).optional(),
});

export const competitorBulk = z.object({
  ids: z.array(z.uuid()).min(1).max(100),
  action: z.enum(['collect', 'pause', 'resume', 'tag']),
  tag: z.string().trim().min(1).max(40).optional(),
});

/* ============ Tham chiếu và snapshot ============ */
export const referenceCreate = z.object({
  url: z.string().trim().min(5, 'Nhập URL video').max(800),
  platform: z.enum(RADAR_PLATFORMS).optional(),
  title: z.string().trim().max(300).optional(),
  competitor_id: z.uuid().optional(),
  published_at: z.iso.datetime({ offset: true }).optional(),
  topic: z.string().trim().max(120).optional(),
  language: z.string().trim().max(10).optional(),
});

const metricNum = z.number().int().min(0).nullable().optional();
export const snapshotCreate = z.object({
  observed_at: z.iso.datetime({ offset: true }),
  views: metricNum,
  likes: metricNum,
  comments: metricNum,
  shares: metricNum,
  published_at: z.iso.datetime({ offset: true }).optional(),
  note: z.string().max(300).optional(),
});

export const ANALYSIS_KINDS = ['hook', 'structure', 'pacing', 'character', 'topic'] as const;
export const ANALYSIS_KIND_LABELS: Record<(typeof ANALYSIS_KINDS)[number], string> = {
  hook: 'Hook mở đầu',
  structure: 'Cấu trúc kể chuyện',
  pacing: 'Nhịp dựng',
  character: 'Nhân vật',
  topic: 'Chủ đề',
};
export const analyzeBody = z.object({ kind: z.enum(ANALYSIS_KINDS), confirm: z.boolean().default(false) });
export const analysisPatch = z.object({
  summary: z.string().trim().min(3, 'Nhập tóm tắt').max(4000),
  items: z.array(z.object({ start_s: z.number().min(0).nullable().optional(), end_s: z.number().min(0).nullable().optional(), label: z.string().max(80).optional(), text: z.string().min(1).max(1000) })).max(50).default([]),
});

/* ============ Cơ hội ============ */
export const fitComponent = z.object({ score: z.number().min(0).max(100), reason: z.string().trim().min(2, 'Nêu lý do').max(300) });
export const fitInput = z.object({ audience: fitComponent, topic: fitComponent, goal: fitComponent });

export const briefSchema = z.object({
  title: z.string().trim().min(2, 'Tiêu đề 2 đến 200 ký tự').max(200),
  angle: z.string().trim().max(2000).optional(),
  key_points: z.array(z.string().trim().min(1).max(300)).max(10).optional(),
  cta: z.string().trim().max(200).optional(),
  deadline: z.iso.datetime({ offset: true }).nullable().optional(),
});
export type Brief = z.infer<typeof briefSchema>;

export const opportunityCreate = z.object({
  title: z.string().trim().min(2, 'Tiêu đề 2 đến 200 ký tự').max(200),
  topic: z.string().trim().max(120).optional(),
  brand_id: z.uuid().optional(),
  reference_ids: z.array(z.uuid()).min(1, 'Chọn ít nhất một video tham chiếu').max(10),
  window_end: z.iso.datetime({ offset: true }).optional(),
});

export const opportunityPatch = z.object({
  expected_revision: z.number().int(),
  title: z.string().trim().min(2).max(200).optional(),
  topic: z.string().trim().max(120).nullable().optional(),
  brand_id: z.uuid().nullable().optional(),
  brief: briefSchema.optional(),
  window_start: z.iso.datetime({ offset: true }).nullable().optional(),
  window_end: z.iso.datetime({ offset: true }).nullable().optional(),
  status: z.enum(['new', 'evaluating', 'selected', 'skipped', 'expired']).optional(),
});

export const scoreBody = z.object({ fit: fitInput.optional() });

export const assignBody = z.object({
  channel_ids: z.array(z.uuid()).min(1, 'Chọn ít nhất một kênh').max(10),
  agent_id: z.uuid().nullable().optional(),
  variants: z.number().int().min(1, 'Ít nhất 1').max(10, 'Tối đa 10').default(1),
  budget: z.object({ amount_minor: z.number().int().min(0), currency: z.string().length(3) }).nullable().optional(),
  note: z.string().max(500).optional(),
});
export type AssignBody = z.infer<typeof assignBody>;

export const variantBody = assignBody.extend({ reason: z.string().trim().min(3, 'Nêu mục đích biến thể').max(300) });

export const CONFIDENCE_LABELS: Record<string, string> = { low: 'Thấp', medium: 'Trung bình', high: 'Cao' };

/** Phân nhóm điểm ưu tiên để lọc (P null = chưa đủ dữ liệu). */
export const PRIORITY_BUCKETS = [
  { value: 'high', label: 'Từ 70 trở lên' },
  { value: 'mid', label: '50 đến dưới 70' },
  { value: 'low', label: 'Dưới 50' },
  { value: 'none', label: 'Chưa đủ dữ liệu' },
] as const;
