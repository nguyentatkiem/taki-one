import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { audit, emit } from '../audit';
import { one, q, type Db } from '../db';
import { storagePath } from '../storage';

/**
 * Kho tài nguyên (đặc tả mục 14, S23): nhận diện MIME thật bằng magic bytes,
 * kiểm quyền sử dụng trước khi dùng cho nhiệm vụ, xử lý metadata bất đồng bộ.
 */

export type SniffResult = { mime: string; ext: string; kind: 'video' | 'image' | 'audio' | 'font' | 'document' | 'archive' | 'text' } | null;

/** Nhận diện định dạng từ nội dung (không tin đuôi file hay mimetype trình duyệt gửi). */
export function sniffMime(head: Buffer): SniffResult {
  const b = head;
  const s = (start: number, end: number) => b.subarray(start, end).toString('latin1');
  if (b.length >= 12 && s(4, 8) === 'ftyp') {
    const brand = s(8, 12);
    if (/^(M4A |M4B )/.test(brand)) return { mime: 'audio/mp4', ext: 'm4a', kind: 'audio' };
    if (brand === 'qt  ') return { mime: 'video/quicktime', ext: 'mov', kind: 'video' };
    return { mime: 'video/mp4', ext: 'mp4', kind: 'video' };
  }
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { mime: 'video/webm', ext: 'webm', kind: 'video' };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg', kind: 'image' };
  if (b.length >= 8 && b[0] === 0x89 && s(1, 4) === 'PNG') return { mime: 'image/png', ext: 'png', kind: 'image' };
  if (b.length >= 6 && (s(0, 6) === 'GIF87a' || s(0, 6) === 'GIF89a')) return { mime: 'image/gif', ext: 'gif', kind: 'image' };
  if (b.length >= 12 && s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp', kind: 'image' };
  if (b.length >= 12 && s(0, 4) === 'RIFF' && s(8, 12) === 'WAVE') return { mime: 'audio/wav', ext: 'wav', kind: 'audio' };
  if (b.length >= 12 && s(0, 4) === 'FORM' && (s(8, 12) === 'AIFF' || s(8, 12) === 'AIFC')) return { mime: 'audio/aiff', ext: 'aiff', kind: 'audio' };
  if (b.length >= 3 && s(0, 3) === 'ID3') return { mime: 'audio/mpeg', ext: 'mp3', kind: 'audio' };
  if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return { mime: 'audio/mpeg', ext: 'mp3', kind: 'audio' };
  if (b.length >= 4 && s(0, 4) === 'OggS') return { mime: 'audio/ogg', ext: 'ogg', kind: 'audio' };
  if (b.length >= 5 && s(0, 5) === '%PDF-') return { mime: 'application/pdf', ext: 'pdf', kind: 'document' };
  if (b.length >= 4 && b[0] === 0x00 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return { mime: 'font/ttf', ext: 'ttf', kind: 'font' };
  if (b.length >= 4 && s(0, 4) === 'OTTO') return { mime: 'font/otf', ext: 'otf', kind: 'font' };
  if (b.length >= 4 && s(0, 4) === 'wOF2') return { mime: 'font/woff2', ext: 'woff2', kind: 'font' };
  if (b.length >= 4 && s(0, 4) === 'wOFF') return { mime: 'font/woff', ext: 'woff', kind: 'font' };
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return { mime: 'application/zip', ext: 'zip', kind: 'archive' };
  if (b.length && !b.includes(0x00)) {
    // văn bản thuần UTF-8 (không có byte NUL)
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(0, Math.min(b.length, 4096 - 4)));
      return { mime: 'text/plain', ext: 'txt', kind: 'text' };
    } catch {
      return null;
    }
  }
  return null;
}

/** Loại tài nguyên được phép nhận theo nhóm nội dung thật. */
export const ALLOWED_KINDS: Record<string, string[]> = {
  video: ['video'],
  image: ['image'],
  audio: ['audio'],
  voice: ['audio'],
  font: ['font'],
  document: ['document', 'text', 'archive'],
  template: ['archive', 'document', 'image', 'video', 'text'],
  character: ['image', 'video'],
};

/** Giới hạn dung lượng theo loại (MB), cấu hình ở server. */
export function maxBytesFor(type: string): number {
  const globalMb = Number(process.env.UPLOAD_MAX_MB || 500);
  const perType: Record<string, number> = { image: 25, audio: 200, voice: 200, font: 20, document: 50, template: 200, character: 50, video: globalMb };
  return Math.min(globalMb, perType[type] ?? globalMb) * 1024 * 1024;
}

const EXT_KIND: Record<string, SniffResult extends null ? never : NonNullable<SniffResult>['kind']> = {
  mp4: 'video', mov: 'video', webm: 'video', m4v: 'video',
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image',
  mp3: 'audio', wav: 'audio', m4a: 'audio', aiff: 'audio', aif: 'audio', ogg: 'audio',
  ttf: 'font', otf: 'font', woff: 'font', woff2: 'font',
  pdf: 'document', docx: 'archive', xlsx: 'archive', pptx: 'archive', zip: 'archive', psd: 'image', prproj: 'archive',
  txt: 'text', md: 'text', json: 'text', csv: 'text', srt: 'text',
};

/** Đuôi file khai báo phải khớp nội dung thật (ví dụ .mp4 chứa văn bản bị từ chối). */
export function extensionMatches(filename: string, sniff: NonNullable<SniffResult>): boolean {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const expected = EXT_KIND[ext];
  if (!expected) return false;
  return expected === sniff.kind;
}

export function inferAssetType(sniff: NonNullable<SniffResult>): string {
  if (sniff.kind === 'text' || sniff.kind === 'archive') return 'document';
  return sniff.kind;
}

/* ---------------- Kiểm quyền sử dụng ---------------- */
export type UsageCheck = { asset_id: string; usable: boolean; blockers: string[]; warnings: string[] };

/**
 * Tài nguyên hạn chế, hết hạn, lưu trữ hoặc không cho phép kênh đích bị chặn kèm lý do.
 * Chưa xác nhận quyền là cảnh báo (strict = true thì chặn).
 */
export async function checkAssetUsage(db: Db, ws: string, assetIds: string[], channelId?: string | null, opts: { strict?: boolean } = {}): Promise<UsageCheck[]> {
  const ch = channelId ? await one<{ platform: string; name: string }>(db, `select platform, name from channels where id = $1 and workspace_id = $2`, [channelId, ws]) : null;
  const rows = await q<any>(db, `select id, name, status, rights_status, expires_at, permitted_channels, archived_at from assets where workspace_id = $1 and id = any($2::uuid[])`, [ws, assetIds]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const now = Date.now();
  return assetIds.map((id) => {
    const a = byId.get(id);
    const blockers: string[] = [];
    const warnings: string[] = [];
    if (!a) return { asset_id: id, usable: false, blockers: ['Tài nguyên không tồn tại trong workspace'], warnings };
    if (a.archived_at || a.status === 'archived') blockers.push('Tài nguyên đã lưu trữ, không dùng cho nhiệm vụ mới');
    else if (a.status !== 'ready') blockers.push(a.status === 'failed' ? 'Tài nguyên xử lý lỗi' : 'Tài nguyên đang xử lý, chưa sẵn sàng');
    if (a.rights_status === 'expired' || (a.expires_at && new Date(a.expires_at).getTime() < now)) blockers.push('Quyền sử dụng đã hết hạn');
    const permitted: string[] = a.permitted_channels ?? [];
    if (a.rights_status === 'restricted') {
      if (!ch) blockers.push('Tài nguyên hạn chế: cần chọn kênh đích để kiểm tra phạm vi cho phép');
      else if (!permitted.includes(ch.platform)) blockers.push(`Tài nguyên hạn chế: không được phép dùng trên ${ch.platform} (kênh ${ch.name})`);
    } else if (ch && permitted.length && !permitted.includes(ch.platform)) {
      blockers.push(`Giấy phép chỉ cho phép ${permitted.join(', ')}, kênh đích là ${ch.platform}`);
    }
    if (a.rights_status === 'unconfirmed') (opts.strict ? blockers : warnings).push('Chưa xác nhận quyền sử dụng');
    return { asset_id: id, usable: blockers.length === 0, blockers, warnings };
  });
}

/** Các nơi đang tham chiếu tài nguyên (video version, cảnh, phong cách). */
export async function assetReferences(db: Db, ws: string, assetId: string) {
  const versionIds = (await q<{ id: string }>(db, `select id from asset_versions where workspace_id = $1 and asset_id = $2`, [ws, assetId])).map((r) => r.id);
  const videoVersions = versionIds.length
    ? await q<{ id: string; video_id: string; version_number: number; title: string; code: string }>(
        db,
        `select vv.id, vv.video_id, vv.version_number, v.title, v.code from video_versions vv join videos v on v.id = vv.video_id
          where vv.workspace_id = $1 and vv.asset_version_ids && $2::uuid[] order by vv.created_at desc limit 50`,
        [ws, versionIds],
      )
    : [];
  const scenes = await q<{ id: string; video_id: string }>(
    db,
    `select sr.id, s.video_id from scene_revisions sr join scenes s on s.id = sr.scene_id where sr.workspace_id = $1 and $2 = any(sr.asset_refs) limit 50`,
    [ws, assetId],
  );
  const styles = await q<{ id: string; style_id: string; version_label: string; name: string }>(
    db,
    `select sv.id, sv.style_id, sv.version_label, s.name from style_versions sv join styles s on s.id = sv.style_id where sv.workspace_id = $1 and $2 = any(sv.asset_refs) limit 50`,
    [ws, assetId],
  );
  return { video_versions: videoVersions, scene_revisions: scenes, style_versions: styles, total: videoVersions.length + scenes.length + styles.length };
}

/* ---------------- Xử lý metadata (worker) ---------------- */
function ffprobeBin() {
  for (const p of ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe']) if (existsSync(p)) return p;
  return 'ffprobe';
}
function ffmpegBin() {
  for (const p of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']) if (existsSync(p)) return p;
  return 'ffmpeg';
}

function run(bin: string, args: string[], timeoutMs = 60_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(t);
      resolve({ code: -1, stdout, stderr: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

export async function probeMedia(path: string): Promise<{ ok: boolean; meta: Record<string, unknown>; error?: string }> {
  const r = await run(ffprobeBin(), ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', path]);
  if (r.code !== 0) return { ok: false, meta: {}, error: r.stderr.slice(0, 300) || 'ffprobe không đọc được tệp' };
  try {
    const j = JSON.parse(r.stdout);
    const streams: any[] = j.streams ?? [];
    const v = streams.find((s) => s.codec_type === 'video');
    const dur = Number(j.format?.duration);
    return {
      ok: true,
      meta: {
        duration_ms: Number.isFinite(dur) ? Math.round(dur * 1000) : null,
        width: v?.width ?? null,
        height: v?.height ?? null,
        has_audio: streams.some((s) => s.codec_type === 'audio'),
        has_video: !!v,
      },
    };
  } catch {
    return { ok: false, meta: {}, error: 'Không đọc được kết quả ffprobe' };
  }
}

/**
 * Xử lý một phiên bản tài nguyên: đọc metadata, tạo ảnh thu nhỏ cho video, chuyển processing → ready/failed.
 * Idempotent: phiên bản đã ready/failed thì bỏ qua.
 */
export async function processAssetVersion(db: Db, versionId: string) {
  const v = await one<any>(db, `select av.*, a.type, a.workspace_id as ws from asset_versions av join assets a on a.id = av.asset_id where av.id = $1`, [versionId]);
  if (!v) return { skipped: 'Không thấy phiên bản tài nguyên' };
  if (v.status !== 'processing') return { skipped: `Đã xử lý (${v.status})` };
  let meta: Record<string, unknown> = { ...(v.meta ?? {}) };
  let status: 'ready' | 'failed' = 'ready';
  let error: string | undefined;
  if (v.storage_key && /^(video|audio|image)\//.test(v.mime ?? '')) {
    const path = storagePath(v.storage_key);
    const p = await probeMedia(path);
    if (p.ok) {
      meta = { ...meta, ...p.meta };
      if (String(v.mime).startsWith('video/')) {
        const thumbKey = v.storage_key.replace(/\.[a-z0-9]+$/i, '') + '.thumb.jpg';
        const tmp = storagePath(thumbKey);
        const at = Math.min(1, Math.max(0, Number(meta.duration_ms ?? 0) / 2000));
        const r = await run(ffmpegBin(), ['-y', '-v', 'error', '-ss', String(at), '-i', path, '-frames:v', '1', '-vf', 'scale=480:-2', tmp]);
        if (r.code === 0 && existsSync(tmp)) meta.thumbnail_key = thumbKey;
      }
    } else if (String(v.mime).startsWith('video/') || String(v.mime).startsWith('audio/')) {
      status = 'failed';
      error = p.error;
    } else {
      meta.probe_note = 'Không đọc được kích thước ảnh';
    }
  }
  if (error) meta.error = error;
  await q(db, `update asset_versions set status = $2, meta = $3 where id = $1 and status = 'processing'`, [versionId, status, JSON.stringify(meta)]);
  await q(db, `update assets set status = $2, updated_at = now() where id = $1 and status = 'processing'`, [v.asset_id, status]);
  await audit(db, { workspace_id: v.ws, actor_type: 'worker', action: `asset.process_${status}`, entity_type: 'asset', entity_id: v.asset_id, after: { version_id: versionId, meta } });
  await emit(db, v.ws, 'asset.processed', { asset_id: v.asset_id, version_id: versionId, status });
  return { status, meta };
}
