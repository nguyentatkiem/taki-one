/**
 * Công thức xếp hạng cơ hội (đặc tả mục 07). Đây là heuristic khởi tạo có thể cấu hình,
 * cần hiệu chỉnh bằng dữ liệu thật. Không dùng nhãn "chắc chắn viral".
 */
export const ALGORITHM_VERSION = 'opp-score/1.0';
export const MIN_SNAPSHOT_GAP_MIN = 30;
export const MIN_BASELINE_VIDEOS = 5;
export const WEIGHTS = { burst: 0.45, fit: 0.35, timeliness: 0.2 } as const;
export const FIT_WEIGHTS = { audience: 0.4, topic: 0.3, goal: 0.3 } as const;

export type SnapshotPoint = {
  observed_at: string | Date;
  views: number | null | undefined;
  source: string;
};

export type VelocityResult =
  | { value: number; hours: number; from: SnapshotPoint; to: SnapshotPoint; flags: string[] }
  | { value: null; reason: string; flags: string[] };

const t = (d: string | Date) => new Date(d).getTime();

/** v = max(0, views mới − views cũ) / số giờ; hai mốc hợp lệ, cách ≥ 30 phút, cùng nguồn. */
export function velocityBetween(older: SnapshotPoint, newer: SnapshotPoint): VelocityResult {
  const flags: string[] = [];
  if (older.views == null || newer.views == null) return { value: null, reason: 'Thiếu số lượt xem ở một mốc', flags };
  if (older.source !== newer.source) return { value: null, reason: 'Hai mốc khác nguồn, không so được', flags };
  const hours = (t(newer.observed_at) - t(older.observed_at)) / 3_600_000;
  if (hours * 60 < MIN_SNAPSHOT_GAP_MIN) return { value: null, reason: 'Hai mốc cách nhau dưới 30 phút', flags };
  const delta = newer.views - older.views;
  if (delta < 0) flags.push('count_decreased');
  return { value: Math.max(0, delta) / hours, hours, from: older, to: newer, flags };
}

/** Chọn mốc mới nhất và mốc hợp lệ gần nhất trước đó (cùng nguồn, cách ≥ 30 phút). */
export function latestVelocity(snapshots: SnapshotPoint[]): VelocityResult {
  const valid = snapshots.filter((s) => s.views != null).sort((a, b) => t(a.observed_at) - t(b.observed_at));
  if (valid.length < 2) return { value: null, reason: 'Chỉ có một mốc quan sát, chưa tính được tốc độ', flags: [] };
  const newest = valid[valid.length - 1];
  for (let i = valid.length - 2; i >= 0; i--) {
    const older = valid[i];
    if (older.source !== newest.source) continue;
    if ((t(newest.observed_at) - t(older.observed_at)) / 60_000 < MIN_SNAPSHOT_GAP_MIN) continue;
    return velocityBetween(older, newest);
  }
  return { value: null, reason: 'Không có cặp mốc cùng nguồn cách nhau ít nhất 30 phút', flags: [] };
}

/** Nhóm tuổi đăng để chỉ so video có tuổi tương đương. */
export function ageBucket(publishedAt: string | Date | null | undefined, at: string | Date): string | null {
  if (!publishedAt) return null;
  const h = (t(at) - t(publishedAt)) / 3_600_000;
  if (h < 0) return null;
  if (h < 6) return '0-6h';
  if (h < 24) return '6-24h';
  if (h < 72) return '1-3d';
  if (h < 168) return '3-7d';
  if (h < 720) return '7-30d';
  return '30d+';
}

export const AGE_BUCKET_LABELS: Record<string, string> = {
  '0-6h': 'dưới 6 giờ',
  '6-24h': '6 đến 24 giờ',
  '1-3d': '1 đến 3 ngày',
  '3-7d': '3 đến 7 ngày',
  '7-30d': '7 đến 30 ngày',
  '30d+': 'trên 30 ngày',
};

export function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** B = min(100, 25 × log2(1 + tỷ lệ tốc độ)). */
export function burstFromRatio(ratio: number): number {
  return Math.min(100, 25 * Math.log2(1 + Math.max(0, ratio)));
}

export type VideoSeries = { id?: string; published_at: string | Date | null; snapshots: SnapshotPoint[] };

export type BurstResult = {
  value: number | null;
  reason?: string;
  velocity: number | null;
  ratio: number | null;
  baseline_median: number | null;
  baseline_count: number;
  age_bucket: string | null;
  flags: string[];
  method: string;
};

/** Điểm bùng nổ: so tốc độ với trung vị video cùng kênh, cùng nhóm tuổi; cần ≥ 5 video nền. */
export function computeBurst(target: VideoSeries, baseline: VideoSeries[]): BurstResult {
  const method = 'Trung vị tốc độ video cùng kênh, cùng nhóm tuổi đăng';
  const v = latestVelocity(target.snapshots);
  if (v.value == null) {
    return { value: null, reason: v.reason, velocity: null, ratio: null, baseline_median: null, baseline_count: 0, age_bucket: null, flags: v.flags, method };
  }
  const bucket = ageBucket(target.published_at, v.to.observed_at);
  if (!bucket) {
    return { value: null, reason: 'Thiếu thời điểm đăng nên không xác định nhóm tuổi', velocity: v.value, ratio: null, baseline_median: null, baseline_count: 0, age_bucket: null, flags: v.flags, method };
  }
  const peers: number[] = [];
  for (const b of baseline) {
    if (b.id && target.id && b.id === target.id) continue;
    const bv = latestVelocity(b.snapshots);
    if (bv.value == null) continue;
    if (ageBucket(b.published_at, bv.to.observed_at) !== bucket) continue;
    peers.push(bv.value);
  }
  if (peers.length < MIN_BASELINE_VIDEOS) {
    return {
      value: null,
      reason: `Cần tối thiểu ${MIN_BASELINE_VIDEOS} video nền cùng nhóm tuổi (${AGE_BUCKET_LABELS[bucket]}), hiện có ${peers.length}`,
      velocity: v.value, ratio: null, baseline_median: null, baseline_count: peers.length, age_bucket: bucket, flags: v.flags, method,
    };
  }
  const med = median(peers)!;
  if (med <= 0) {
    return { value: null, reason: 'Trung vị tốc độ nền bằng 0, không chia được', velocity: v.value, ratio: null, baseline_median: med, baseline_count: peers.length, age_bucket: bucket, flags: v.flags, method };
  }
  const ratio = v.value / med;
  return { value: round1(burstFromRatio(ratio)), velocity: v.value, ratio, baseline_median: med, baseline_count: peers.length, age_bucket: bucket, flags: v.flags, method };
}

export type FitComponent = { score: number; reason: string };
export type FitInput = { audience: FitComponent; topic: FitComponent; goal: FitComponent };

/** F = 40% đúng khách hàng + 30% đúng chủ đề + 30% đúng mục tiêu. */
export function computeFit(f: FitInput): number {
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  return round1(FIT_WEIGHTS.audience * clamp(f.audience.score) + FIT_WEIGHTS.topic * clamp(f.topic.score) + FIT_WEIGHTS.goal * clamp(f.goal.score));
}

/** Điểm kịp thời T 0–100 từ cửa sổ thời điểm: còn nhiều thời gian thì cao, sắp hết thì thấp. */
export function computeTimeliness(windowEnd: string | Date | null | undefined, now: string | Date = new Date()): { value: number; reason: string } {
  if (!windowEnd) return { value: 50, reason: 'Chưa có cửa sổ thời điểm, dùng mức trung bình 50' };
  const hoursLeft = (t(windowEnd) - t(now)) / 3_600_000;
  if (hoursLeft <= 0) return { value: 0, reason: 'Đã hết cửa sổ thời điểm' };
  if (hoursLeft >= 72) return { value: 100, reason: 'Còn từ 72 giờ trở lên' };
  return { value: round1((hoursLeft / 72) * 100), reason: `Còn ${Math.round(hoursLeft)} giờ trong cửa sổ` };
}

/** P = 0,45B + 0,35F + 0,20T; thiếu B thì P null và vào danh sách cần đánh giá thủ công. */
export function computePriority(B: number | null, F: number | null, T: number | null): number | null {
  if (B == null || F == null || T == null) return null;
  return round1(WEIGHTS.burst * B + WEIGHTS.fit * F + WEIGHTS.timeliness * T);
}

export type OpportunityScore = {
  burst: number | null;
  burst_reason?: string;
  fit: number;
  fit_components: FitInput;
  timeliness: number;
  timeliness_reason: string;
  priority: number | null;
  priority_reason?: string;
  needs_manual_review: boolean;
  confidence: 'low' | 'medium' | 'high';
  evidence: { burst: BurstResult };
  algorithm_version: string;
  scored_at: string;
};

export function scoreOpportunity(input: {
  target: VideoSeries;
  baseline: VideoSeries[];
  fit: FitInput;
  windowEnd?: string | Date | null;
  now?: Date;
}): OpportunityScore {
  const now = input.now ?? new Date();
  const burst = computeBurst(input.target, input.baseline);
  const fit = computeFit(input.fit);
  const tm = computeTimeliness(input.windowEnd, now);
  const priority = computePriority(burst.value, fit, tm.value);
  // Độ tin cậy hiển thị độc lập, không phải xác suất viral
  let confidence: 'low' | 'medium' | 'high' = 'low';
  if (burst.value != null) confidence = burst.baseline_count >= 15 && !burst.flags.length ? 'high' : 'medium';
  return {
    burst: burst.value,
    burst_reason: burst.reason,
    fit,
    fit_components: input.fit,
    timeliness: tm.value,
    timeliness_reason: tm.reason,
    priority,
    priority_reason: priority == null ? 'Thiếu điểm bùng nổ nên chưa tính điểm ưu tiên; cần đánh giá thủ công' : undefined,
    needs_manual_review: priority == null,
    confidence,
    evidence: { burst },
    algorithm_version: ALGORITHM_VERSION,
    scored_at: now.toISOString(),
  };
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}
