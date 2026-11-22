/**
 * Kiểm tra chất lượng (đặc tả mục 11): kiểm tra máy xác định + rubric.
 * Báo cáo tách blocker và warning; thiếu dữ liệu chuyển review_required.
 */
export type Probe = {
  readable: boolean;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  has_audio: boolean | null;
  black_ratio: number | null;       // tỉ lệ thời lượng khung hình đen
  subtitles_in_safe_zone: boolean | null;
  duplicate_of: string | null;      // video version trùng checksum
};

export type QaCheck = {
  key: string;
  label: string;
  kind: 'machine' | 'rubric';
  status: 'pass' | 'fail' | 'warn' | 'unknown';
  severity: 'blocker' | 'warning';
  detail?: string;
};

export type QaReport = {
  checks: QaCheck[];
  blockers: QaCheck[];
  warnings: QaCheck[];
  review_required: boolean;
  passed: number;
  total: number;
  evaluated_at: string;
};

export type QaTarget = { aspect_ratio: string; min_duration_s?: number; max_duration_s?: number };

export function machineChecks(p: Probe, target: QaTarget): QaCheck[] {
  const checks: QaCheck[] = [];
  const add = (c: QaCheck) => checks.push(c);
  add({ key: 'readable', label: 'File đọc được', kind: 'machine', severity: 'blocker', status: p.readable ? 'pass' : 'fail' });
  if (!p.readable) return checks;
  const dur = p.duration_ms == null ? null : p.duration_ms / 1000;
  const durOk = dur != null && (target.min_duration_s == null || dur >= target.min_duration_s) && (target.max_duration_s == null || dur <= target.max_duration_s);
  add({ key: 'duration', label: 'Thời lượng đúng mục tiêu', kind: 'machine', severity: 'blocker', status: dur == null ? 'unknown' : durOk ? 'pass' : 'fail', detail: dur == null ? 'Không đọc được thời lượng' : `${dur.toFixed(1)} giây` });
  const [rw, rh] = target.aspect_ratio.split(':').map(Number);
  const ratioOk = p.width && p.height ? Math.abs(p.width / p.height - rw / rh) < 0.01 : null;
  add({ key: 'aspect', label: `Tỉ lệ ${target.aspect_ratio}`, kind: 'machine', severity: 'blocker', status: ratioOk == null ? 'unknown' : ratioOk ? 'pass' : 'fail', detail: p.width && p.height ? `${p.width}x${p.height}` : undefined });
  add({ key: 'audio', label: 'Có track âm thanh', kind: 'machine', severity: 'blocker', status: p.has_audio == null ? 'unknown' : p.has_audio ? 'pass' : 'fail' });
  add({ key: 'subtitle_bounds', label: 'Phụ đề trong vùng an toàn', kind: 'machine', severity: 'warning', status: p.subtitles_in_safe_zone == null ? 'unknown' : p.subtitles_in_safe_zone ? 'pass' : 'warn' });
  add({ key: 'black_frames', label: 'Không có khung hình trống', kind: 'machine', severity: 'blocker', status: p.black_ratio == null ? 'unknown' : p.black_ratio > 0.2 ? 'fail' : p.black_ratio > 0.02 ? 'warn' : 'pass', detail: p.black_ratio == null ? undefined : `${Math.round(p.black_ratio * 100)}% thời lượng đen` });
  add({ key: 'duplicate', label: 'Không trùng file đã có', kind: 'machine', severity: 'warning', status: p.duplicate_of ? 'warn' : 'pass', detail: p.duplicate_of ? 'Trùng checksum với một phiên bản khác' : undefined });
  return checks;
}

export function buildReport(checks: QaCheck[], now = new Date()): QaReport {
  const blockers = checks.filter((c) => c.severity === 'blocker' && c.status === 'fail');
  const warnings = checks.filter((c) => c.status === 'warn' || (c.severity === 'warning' && c.status === 'fail'));
  const unknown = checks.some((c) => c.status === 'unknown');
  return {
    checks,
    blockers,
    warnings,
    review_required: unknown || checks.some((c) => c.kind === 'rubric' && c.status !== 'pass'),
    passed: checks.filter((c) => c.status === 'pass').length,
    total: checks.length,
    evaluated_at: now.toISOString(),
  };
}

/** Rubric mặc định: chưa có người hoặc AI chấm thì để unknown, không tự cho đạt. */
export const DEFAULT_RUBRIC = [
  { key: 'brief_fit', label: 'Đúng brief' },
  { key: 'character_consistency', label: 'Nhất quán nhân vật' },
  { key: 'accuracy', label: 'Chính xác nội dung' },
  { key: 'av_quality', label: 'Chất lượng nghe nhìn' },
] as const;
