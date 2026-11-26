import { DomainError } from './errors';

/**
 * Kế thừa cấu hình phong cách (đặc tả mục 09):
 * mặc định hệ thống → thương hiệu → kênh → agent (gồm phiên bản style) → nhiệm vụ.
 * Trường đã khoá ở cấp trên không được ghi đè ở cấp dưới. Mỗi giá trị ghi nguồn kế thừa.
 */
export type Layer = {
  scope: string;              // system | brand | channel | style | agent | task
  label?: string;             // tên hiển thị, ví dụ "Thương hiệu TAKI"
  values: Record<string, unknown>; // đường dẫn phẳng "text.font"
  locked_fields?: string[];
};

export type ResolvedField = { value: unknown; source: string; source_label?: string; locked_by?: string };
export type ResolveResult = {
  values: Record<string, unknown>;
  fields: Record<string, ResolvedField>;
  violations: { field: string; scope: string; locked_by: string }[];
};

export function flatten(obj: Record<string, unknown>, prefix = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flatten(v as Record<string, unknown>, key));
    else out[key] = v;
  }
  return out;
}

export function unflatten(flat: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [path, v] of Object.entries(flat)) {
    const parts = path.split('.');
    let cur = out;
    parts.forEach((p, i) => {
      if (i === parts.length - 1) cur[p] = v;
      else cur = (cur[p] ??= {}) as Record<string, unknown>;
    });
  }
  return out;
}

/** Khoá có thể là trường cụ thể ("text.font") hoặc cả nhóm ("text"). */
function lockMatches(lock: string, field: string) {
  return field === lock || field.startsWith(lock + '.');
}

export function resolveLayers(layers: Layer[]): ResolveResult {
  const fields: Record<string, ResolvedField> = {};
  const locks: { lock: string; by: string }[] = [];
  const violations: ResolveResult['violations'] = [];
  for (const layer of layers) {
    for (const [field, value] of Object.entries(layer.values ?? {})) {
      if (value === undefined) continue;
      const lockedBy = locks.find((l) => lockMatches(l.lock, field));
      if (lockedBy) {
        violations.push({ field, scope: layer.scope, locked_by: lockedBy.by });
        continue;
      }
      fields[field] = { value, source: layer.scope, source_label: layer.label };
    }
    for (const lock of layer.locked_fields ?? []) {
      if (!locks.some((l) => l.lock === lock)) locks.push({ lock, by: layer.scope });
    }
  }
  for (const [field, f] of Object.entries(fields)) {
    const l = locks.find((x) => lockMatches(x.lock, field));
    if (l) f.locked_by = l.by;
  }
  const values: Record<string, unknown> = {};
  for (const [k, f] of Object.entries(fields)) values[k] = f.value;
  return { values, fields, violations };
}

/** Kiểm tra trước khi lưu một lớp: trả lỗi 422 nếu ghi đè trường đã khoá ở cấp trên. */
export function assertNoLockedOverride(upperLayers: Layer[], values: Record<string, unknown>) {
  const locks: { lock: string; by: string }[] = [];
  for (const l of upperLayers) for (const lock of l.locked_fields ?? []) locks.push({ lock, by: l.label ?? l.scope });
  const bad = Object.keys(values).flatMap((field) => {
    const hit = locks.find((l) => lockMatches(l.lock, field));
    return hit ? [{ field, by: hit.by }] : [];
  });
  if (bad.length) {
    const fieldErrors = Object.fromEntries(bad.map((b) => [b.field, `Trường đã khoá ở cấp ${b.by}; người có quyền phải tạo phiên bản mới ở cấp nguồn`]));
    throw new DomainError('business_rule', 'Không thể ghi đè trường đã khoá ở cấp trên', { fieldErrors });
  }
}

/** Cấu hình mặc định hệ thống cho mọi phong cách video. */
export const SYSTEM_STYLE_DEFAULTS: Record<string, unknown> = flatten({
  content: { hook_type: 'question', narrative: 'problem_solution', emotion_level: 3, cta: 'Theo dõi kênh để xem tiếp' },
  visual: { palette: ['#2563EB', '#FFFFFF', '#111827'], lighting: 'soft', setting: 'studio', composition: 'center', camera: 'medium' },
  character: { character_asset_id: null, outfit: null, expression: 'friendly', voice_asset_id: null, continuity_rules: [] },
  editing: { cut_pace_s: 2.5, zoom: 'subtle', broll: true, transition: 'cut', graphics: 'minimal' },
  text: { font: 'Inter', size_px: 64, accent_color: '#F59E0B', subtitles: true, position: 'bottom', safe_zone_pct: 10 },
  audio: { voice_asset_id: null, speech_rate: 1.0, music: null, music_volume: 0.15, ducking: true },
  output: { aspect_ratio: '9:16', width: 1080, height: 1920, target_duration_s: 45, platform_profile: 'tiktok' },
});

export const STYLE_GROUPS = ['content', 'visual', 'character', 'editing', 'text', 'audio', 'output'] as const;
export const STYLE_GROUP_LABELS: Record<(typeof STYLE_GROUPS)[number], string> = {
  content: 'Nội dung',
  visual: 'Hình ảnh',
  character: 'Nhân vật',
  editing: 'Dựng',
  text: 'Chữ',
  audio: 'Âm thanh',
  output: 'Đầu ra',
};
