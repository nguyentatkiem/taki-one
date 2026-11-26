import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

/**
 * Tiện ích chạy công cụ tại máy (ffmpeg, ffprobe, say). App mở từ Finder có PATH tối thiểu
 * nên dò thêm các thư mục Homebrew thường gặp.
 */
const EXTRA_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

const cache = new Map<string, string | null>();

export function findBinary(name: string): string | null {
  if (cache.has(name)) return cache.get(name)!;
  const envKey = `${name.toUpperCase()}_PATH`;
  const fromEnv = process.env[envKey];
  let found: string | null = null;
  if (fromEnv && existsSync(fromEnv)) found = fromEnv;
  else {
    const dirs = [...(process.env.PATH ?? '').split(':').filter(Boolean), ...EXTRA_DIRS];
    for (const d of dirs) {
      const p = `${d}/${name}`;
      if (existsSync(p)) {
        found = p;
        break;
      }
    }
  }
  cache.set(name, found);
  return found;
}

export type CmdResult = { code: number; stdout: string; stderr: string };

export function runCmd(bin: string, args: string[], opts: { timeoutMs?: number; signal?: AbortSignal; input?: string } = {}): Promise<CmdResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const kill = () => child.kill('SIGKILL');
    const timer = setTimeout(() => {
      kill();
      reject(new Error(`${bin} quá thời gian ${Math.round((opts.timeoutMs ?? 120_000) / 1000)} giây`));
    }, opts.timeoutMs ?? 120_000);
    opts.signal?.addEventListener('abort', kill, { once: true });
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => {
      stderr += d;
      if (stderr.length > 20_000) stderr = stderr.slice(-10_000);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', kill);
      resolve({ code: code ?? -1, stdout, stderr });
    });
    if (opts.input != null) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

export type MediaInfo = {
  readable: boolean;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  has_audio: boolean;
  has_video: boolean;
  error?: string;
};

/** Đọc thông tin file media bằng ffprobe. File hỏng hoặc không có trả readable = false. */
export async function probeMedia(path: string): Promise<MediaInfo> {
  const bin = findBinary('ffprobe');
  if (!bin) return { readable: false, duration_ms: null, width: null, height: null, has_audio: false, has_video: false, error: 'Không có ffprobe trên máy' };
  if (!existsSync(path)) return { readable: false, duration_ms: null, width: null, height: null, has_audio: false, has_video: false, error: 'Không có file' };
  try {
    const r = await runCmd(bin, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', path], { timeoutMs: 30_000 });
    if (r.code !== 0) return { readable: false, duration_ms: null, width: null, height: null, has_audio: false, has_video: false, error: r.stderr.slice(0, 300) };
    const j = JSON.parse(r.stdout);
    const streams: any[] = j.streams ?? [];
    const v = streams.find((s) => s.codec_type === 'video');
    const dur = j.format?.duration != null ? Math.round(Number(j.format.duration) * 1000) : null;
    return {
      readable: !!(v || streams.length),
      duration_ms: Number.isFinite(dur) ? dur : null,
      width: v?.width ?? null,
      height: v?.height ?? null,
      has_audio: streams.some((s) => s.codec_type === 'audio'),
      has_video: !!v,
    };
  } catch (e) {
    return { readable: false, duration_ms: null, width: null, height: null, has_audio: false, has_video: false, error: (e as Error).message };
  }
}

/** Tỉ lệ thời lượng khung hình đen (blackdetect). Không đo được trả null. */
export async function blackRatio(path: string, durationMs: number | null): Promise<number | null> {
  const bin = findBinary('ffmpeg');
  if (!bin || !durationMs) return null;
  try {
    const r = await runCmd(bin, ['-hide_banner', '-nostats', '-i', path, '-vf', 'blackdetect=d=0.3:pic_th=0.98:pix_th=0.10', '-an', '-f', 'null', '-'], { timeoutMs: 120_000 });
    let black = 0;
    for (const m of r.stderr.matchAll(/black_duration:([\d.]+)/g)) black += Number(m[1]);
    return Math.min(1, (black * 1000) / durationMs);
  } catch {
    return null;
  }
}

export async function hasVoice(voice: string): Promise<boolean> {
  const say = findBinary('say');
  if (!say) return false;
  try {
    const r = await runCmd(say, ['-v', '?'], { timeoutMs: 15_000 });
    return r.stdout.split('\n').some((l) => l.trim().startsWith(voice + ' ') || l.trim().startsWith(voice + '\t'));
  } catch {
    return false;
  }
}
