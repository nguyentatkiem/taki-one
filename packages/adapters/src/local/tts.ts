import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Capability } from '@tva/contracts';
import { AdapterError, type Adapter, type AdapterResult } from '../contract';
import { findBinary, hasVoice, probeMedia, runCmd } from './util';

/**
 * Adapter 'macos_tts': đọc tiếng Việt bằng giọng hệ thống macOS (mặc định "Linh"),
 * chuyển sang AAC m4a bằng ffmpeg. Chỉ dùng thử và nội bộ; giọng hệ thống không phải giọng thương hiệu.
 */
export type LocalTtsIn = { text: string; voice?: string | null; rate?: number | null; out_path: string; step_key?: string };
export type LocalTtsOut = { duration_ms: number | null; voice: string };

const DEFAULT_VOICE = process.env.TTS_VOICE || 'Linh';

export async function ttsLocal(input: LocalTtsIn, signal?: AbortSignal): Promise<LocalTtsOut> {
  const say = findBinary('say');
  const ffmpeg = findBinary('ffmpeg');
  if (!say) throw new AdapterError('unavailable', 'Máy không có lệnh say (chỉ có trên macOS)');
  if (!ffmpeg) throw new AdapterError('unavailable', 'Máy chưa có ffmpeg');
  const text = (input.text ?? '').trim();
  if (!text) throw new AdapterError('input', 'Lời thoại trống');
  const voice = input.voice && /^[A-Za-z][\w ()-]{1,40}$/.test(input.voice) ? input.voice : DEFAULT_VOICE;
  const wpm = Math.round(185 * Math.min(2, Math.max(0.5, input.rate ?? 1)));
  const tmp = join(tmpdir(), `tva-tts-${randomUUID()}.aiff`);
  try {
    const r = await runCmd(say, ['-v', voice, '-r', String(wpm), '-o', tmp, '-f', '-'], { timeoutMs: 120_000, signal, input: text });
    if (r.code !== 0) throw new AdapterError('provider', `say lỗi: ${r.stderr.slice(0, 200)}`);
    mkdirSync(dirname(input.out_path), { recursive: true });
    const c = await runCmd(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', tmp, '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2', input.out_path], { timeoutMs: 120_000, signal });
    if (c.code !== 0) throw new AdapterError('provider', `ffmpeg chuyển audio lỗi: ${c.stderr.slice(-200)}`);
    const info = await probeMedia(input.out_path);
    return { duration_ms: info.duration_ms, voice };
  } finally {
    rmSync(tmp, { force: true });
  }
}

export const macosTtsAdapter: Adapter = {
  id: 'macos_tts',
  label: 'Giọng đọc hệ thống macOS (tiếng Việt)',
  is_mock: false,
  declared: ['tts'] as Capability[],
  async test() {
    const say = findBinary('say');
    const ffmpeg = findBinary('ffmpeg');
    if (!say) return { tts: { supported: false, verified: false, message: 'Không có lệnh say (chỉ macOS)' } };
    if (!ffmpeg) return { tts: { supported: true, verified: false, message: 'Thiếu ffmpeg để chuyển audio' } };
    const ok = await hasVoice(DEFAULT_VOICE);
    return { tts: { supported: true, verified: ok, message: ok ? `Giọng ${DEFAULT_VOICE} sẵn sàng` : `Máy chưa cài giọng ${DEFAULT_VOICE}` } };
  },
  estimate() {
    return { amount_minor: 0, currency: 'VND', basis: 'Chạy trên máy, không tính phí' };
  },
  async invoke(cap, input: LocalTtsIn, ctx): Promise<AdapterResult<LocalTtsOut>> {
    if (cap !== 'tts') throw new AdapterError('not_supported', 'macos_tts chỉ hỗ trợ đọc giọng');
    if (!input?.out_path) throw new AdapterError('input', 'Thiếu out_path');
    const out = await ttsLocal(input, ctx.signal);
    return { state: 'ok', output: out, provider_request_id: null, cost: { actual_minor: 0, currency: 'VND', note: 'Chạy trên máy' } };
  },
};
