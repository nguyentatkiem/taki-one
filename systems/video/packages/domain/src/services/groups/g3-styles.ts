import { VIETNAMESE_FONTS } from '@tva/contracts';
import { flatten, SYSTEM_STYLE_DEFAULTS, unflatten, type Layer } from '../../config-resolve';
import { hashObject } from '../../hash';
import { one, q, type Db } from '../db';

/** Kiểm tra trước khi phát hành phong cách (đặc tả mục 09). */
export type StyleCheck = { key: string; label: string; status: 'pass' | 'fail' | 'warn'; detail?: string; field?: string };

/** Giá trị mà bộ dựng tại máy hỗ trợ; ngoài danh sách cần phương án thay thế (fallbacks). */
export const RENDER_SUPPORT: Record<string, string[]> = {
  'editing.transition': ['cut', 'fade'],
  'editing.zoom': ['none', 'subtle'],
  'output.aspect_ratio': ['9:16', '16:9', '1:1'],
  'text.position': ['top', 'center', 'bottom'],
};

export function styleVersionHash(config: unknown, locked: unknown): string {
  return hashObject({ config: config ?? {}, locked_fields: locked ?? [] });
}

/** Cấu hình đầy đủ = mặc định hệ thống + cấu hình phiên bản (để kiểm tra). */
export function withDefaults(config: Record<string, unknown>): Record<string, unknown> {
  return unflatten({ ...SYSTEM_STYLE_DEFAULTS, ...flatten(config ?? {}) });
}

export async function styleReleaseChecks(db: Db, ws: string, config: Record<string, unknown>): Promise<StyleCheck[]> {
  const f = flatten(withDefaults(config));
  const checks: StyleCheck[] = [];
  const font = String(f['text.font'] ?? '');
  checks.push({ key: 'font_vi', label: 'Font hỗ trợ tiếng Việt', field: 'text.font', status: (VIETNAMESE_FONTS as readonly string[]).includes(font) ? 'pass' : 'fail', detail: (VIETNAMESE_FONTS as readonly string[]).includes(font) ? font : `"${font}" chưa nằm trong danh sách font đủ dấu tiếng Việt` });

  const safe = Number(f['text.safe_zone_pct']);
  const size = Number(f['text.size_px']);
  const width = Number(f['output.width'] ?? 1080);
  const safeOk = Number.isFinite(safe) && safe >= 5 && safe <= 25;
  const sizeOk = Number.isFinite(size) && size >= 24 && size <= width * 0.12;
  checks.push({ key: 'safe_zone', label: 'Phụ đề nằm trong vùng an toàn', field: 'text.safe_zone_pct', status: safeOk && sizeOk ? 'pass' : 'fail', detail: !safeOk ? `Lề an toàn ${f['text.safe_zone_pct']}% phải trong khoảng 5 đến 25%` : !sizeOk ? `Cỡ chữ ${size}px vượt giới hạn cho khung rộng ${width}px` : `Lề ${safe}%, cỡ ${size}px` });

  for (const [field, type, label] of [['character.character_asset_id', 'character', 'Nhân vật'], ['character.voice_asset_id', 'voice', 'Giọng nhân vật'], ['audio.voice_asset_id', 'voice', 'Giọng đọc']] as const) {
    const id = f[field];
    if (!id) continue;
    const a = /^[0-9a-f-]{36}$/i.test(String(id)) ? await one<any>(db, `select id, name, type, rights_status, archived_at from assets where id = $1 and workspace_id = $2`, [id, ws]) : null;
    if (!a || a.archived_at) checks.push({ key: `asset_${field}`, label: `${label} tồn tại trong kho`, field, status: 'fail', detail: 'Không tìm thấy tài nguyên (hoặc đã lưu trữ)' });
    else if (a.type !== type) checks.push({ key: `asset_${field}`, label: `${label} đúng loại`, field, status: 'fail', detail: `Tài nguyên "${a.name}" là loại ${a.type}` });
    else if (a.rights_status !== 'allowed') checks.push({ key: `asset_${field}`, label: `${label} được phép dùng`, field, status: 'warn', detail: `Quyền sử dụng của "${a.name}": ${a.rights_status}` });
    else checks.push({ key: `asset_${field}`, label: `${label} tồn tại trong kho`, field, status: 'pass', detail: a.name });
  }

  const fallbacks = flatten(((config as any)?.fallbacks ?? {}) as Record<string, unknown>);
  for (const [field, allowed] of Object.entries(RENDER_SUPPORT)) {
    const v = f[field];
    if (v == null || allowed.includes(String(v))) continue;
    const fb = fallbacks[field];
    checks.push({
      key: `support_${field}`, label: `Công cụ dựng hỗ trợ ${field}`, field,
      status: fb && allowed.includes(String(fb)) ? 'warn' : 'fail',
      detail: fb && allowed.includes(String(fb)) ? `"${String(v)}" không được hỗ trợ; sẽ dùng phương án thay thế "${String(fb)}"` : `"${String(v)}" không được hỗ trợ; cần khai báo phương án thay thế (fallbacks.${field}) trong số: ${allowed.join(', ')}`,
    });
  }
  return checks;
}

export function diffConfigs(a: Record<string, unknown>, b: Record<string, unknown>) {
  const fa = flatten(a ?? {});
  const fb = flatten(b ?? {});
  const keys = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].sort();
  return keys.filter((k) => JSON.stringify(fa[k]) !== JSON.stringify(fb[k])).map((k) => ({ field: k, a: fa[k] ?? null, b: fb[k] ?? null }));
}

/** Các lớp phía trên một lớp cấu hình (để kiểm tra khoá khi lưu). */
export async function upperLayersFor(db: Db, ws: string, scope: string, scopeId: string): Promise<Layer[]> {
  const layers: Layer[] = [{ scope: 'system', label: 'Mặc định hệ thống', values: SYSTEM_STYLE_DEFAULTS }];
  const push = async (s: string, id: string | null | undefined, label: string) => {
    if (!id) return;
    const r = await one<{ values: Record<string, unknown>; locked_fields: string[] }>(db, `select values, locked_fields from config_layers where workspace_id = $1 and scope_type = $2 and scope_id = $3`, [ws, s, id]);
    if (r) layers.push({ scope: s, label, values: r.values, locked_fields: r.locked_fields });
  };
  const pushStyle = async (svId: string | null | undefined) => {
    if (!svId) return;
    const sv = await one<any>(db, `select sv.config, sv.locked_fields, sv.version_label, s.name from style_versions sv join styles s on s.id = sv.style_id where sv.id = $1 and sv.workspace_id = $2`, [svId, ws]);
    if (sv) layers.push({ scope: 'style', label: `Phong cách ${sv.name} v${sv.version_label}`, values: flatten(sv.config ?? {}), locked_fields: sv.locked_fields ?? [] });
  };
  const channelLayers = async (channelIds: string[]) => {
    for (const cid of channelIds) {
      const ch = await one<{ brand_id: string; name: string }>(db, `select brand_id, name from channels where id = $1 and workspace_id = $2`, [cid, ws]);
      if (!ch) continue;
      await push('brand', ch.brand_id, 'Thương hiệu');
      await push('channel', cid, `Kênh ${ch.name}`);
    }
  };
  if (scope === 'channel') {
    const ch = await one<{ brand_id: string }>(db, `select brand_id from channels where id = $1 and workspace_id = $2`, [scopeId, ws]);
    await push('brand', ch?.brand_id, 'Thương hiệu');
  } else if (scope === 'agent' || scope === 'task') {
    let agentId = scope === 'agent' ? scopeId : null;
    let channels: string[] = [];
    if (scope === 'task') {
      const t = await one<{ agent_id: string | null; channel_ids: string[] }>(db, `select agent_id, channel_ids from tasks where id = $1 and workspace_id = $2`, [scopeId, ws]);
      agentId = t?.agent_id ?? null;
      channels = t?.channel_ids ?? [];
    }
    const cfg = agentId ? await one<{ config: any }>(db, `select acv.config from agents a join agent_config_versions acv on acv.id = a.current_config_version_id where a.id = $1 and a.workspace_id = $2`, [agentId, ws]) : null;
    if (!channels.length) channels = cfg?.config?.target_channels ?? [];
    await channelLayers(channels);
    await pushStyle(cfg?.config?.style_version_id);
    if (scope === 'task') await push('agent', agentId, 'Agent');
  }
  return layers;
}

export async function styleAgentUsage(db: Db, ws: string, styleId: string) {
  return q<{ id: string; name: string; status: string; style_version_id: string; version_label: string }>(
    db,
    `select a.id, a.name, a.status, sv.id as style_version_id, sv.version_label from agents a
       join agent_config_versions acv on acv.id = a.current_config_version_id
       join style_versions sv on sv.id::text = acv.config->>'style_version_id'
      where a.workspace_id = $1 and sv.style_id = $2 and a.archived_at is null order by a.name`,
    [ws, styleId],
  );
}
