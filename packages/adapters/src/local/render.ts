import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Capability } from '@tva/contracts';
import { AdapterError, type Adapter, type AdapterContext, type AdapterResult } from '../contract';
import { overlaySubtitle, paginateSubtitle, renderCardPng, toJpegThumb, type CardStyle } from './card';
import { findBinary, probeMedia, runCmd } from './util';

/**
 * Adapter 'local_render': dựng MP4 dọc H.264 + AAC tại máy bằng ffmpeg hệ thống.
 * Mỗi cảnh: ảnh (ảnh cảnh hoặc thẻ chữ) có phụ đề vẽ sẵn bằng sharp + audio cảnh (hoặc khoảng lặng).
 * Không dùng filter drawtext/subtitles (ffmpeg máy thiếu libfreetype, libass).
 */
export type LocalRenderScene = {
  order: number;
  text: string;
  headline?: string | null;
  image_path?: string | null;
  audio_path?: string | null;
  duration_ms?: number | null;
};

export type LocalRenderIn = {
  scenes: LocalRenderScene[];
  width?: number;
  height?: number;
  fps?: number;
  out_path: string;
  thumb_path?: string | null;
  style?: CardStyle;
  step_key?: string;
};

export type LocalRenderOut = {
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  has_audio: boolean;
  subtitle_bounds_ok: boolean;
  segments: { order: number; duration_ms: number; placeholder_image: boolean; silent: boolean; subtitle_pages: number }[];
};

export async function renderLocal(input: LocalRenderIn, ctx?: Pick<AdapterContext, 'signal'>): Promise<LocalRenderOut> {
  const ffmpeg = findBinary('ffmpeg');
  if (!ffmpeg) throw new AdapterError('unavailable', 'Máy chưa có ffmpeg');
  if (!input.scenes?.length) throw new AdapterError('input', 'Không có cảnh nào để dựng');
  const W = input.width ?? 1080;
  const H = input.height ?? 1920;
  const fps = input.fps ?? 30;
  const style: CardStyle = { ...(input.style ?? {}), width: W, height: H };
  const tmp = join(tmpdir(), `tva-render-${randomUUID()}`);
  mkdirSync(tmp, { recursive: true });
  try {
    const segs: string[] = [];
    const meta: LocalRenderOut['segments'] = [];
    let boundsOk = true;
    const sorted = [...input.scenes].sort((a, b) => a.order - b.order);
    for (const [i, sc] of sorted.entries()) {
      if (ctx?.signal?.aborted) throw new AdapterError('timeout', 'Đã huỷ khi đang dựng');
      const hasImage = !!sc.image_path && existsSync(sc.image_path);
      const base = hasImage ? sc.image_path! : await renderCardPng({ headline: sc.headline ?? sc.text, label: `Cảnh ${sc.order}`, style });
      const pages = style.subtitles === false ? [''] : paginateSubtitle(sc.text ?? '', style, 3);
      const hasAudio = !!sc.audio_path && existsSync(sc.audio_path);
      let audioMs = 0;
      if (hasAudio) audioMs = (await probeMedia(sc.audio_path!)).duration_ms ?? 0;
      const dur = Math.max(audioMs + 350, sc.duration_ms ?? 0, 1500);
      // mỗi trang phụ đề hiện theo tỉ lệ số chữ
      const weights = pages.map((p) => Math.max(1, p.split(/\s+/).filter(Boolean).length));
      const wsum = weights.reduce((a, b) => a + b, 0);
      const imgList: string[] = [];
      for (const [j, page] of pages.entries()) {
        const sub = await overlaySubtitle(base, page, style);
        boundsOk = boundsOk && sub.bounds_ok;
        const png = join(tmp, `s${i}-p${j}.png`);
        writeFileSync(png, sub.buffer);
        if (i === 0 && j === 0 && input.thumb_path) {
          mkdirSync(dirname(input.thumb_path), { recursive: true });
          writeFileSync(input.thumb_path, await toJpegThumb(sub.buffer));
        }
        const d = ((dur * weights[j]) / wsum / 1000).toFixed(3);
        imgList.push(`file '${png.replace(/'/g, "'\\''")}'`, `duration ${d}`);
      }
      imgList.push(imgList[imgList.length - 2]); // concat demuxer cần lặp ảnh cuối
      const listImgs = join(tmp, `s${i}.txt`);
      writeFileSync(listImgs, imgList.join('\n'));
      const seg = join(tmp, `s${i}.mp4`);
      const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listImgs];
      if (hasAudio) args.push('-i', sc.audio_path!);
      else args.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo');
      args.push(
        '-t', (dur / 1000).toFixed(3),
        '-vf', `fps=${fps},scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},format=yuv420p`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-r', String(fps),
        '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
        '-af', 'apad',
        seg,
      );
      const r = await runCmd(ffmpeg, args, { timeoutMs: 180_000, signal: ctx?.signal });
      if (r.code !== 0) throw new AdapterError('provider', `ffmpeg lỗi ở cảnh ${sc.order}: ${r.stderr.slice(-300)}`);
      segs.push(seg);
      meta.push({ order: sc.order, duration_ms: dur, placeholder_image: !hasImage, silent: !hasAudio, subtitle_pages: pages.length });
    }
    const list = join(tmp, 'list.txt');
    writeFileSync(list, segs.map((s) => `file '${s.replace(/'/g, "'\\''")}'`).join('\n'));
    mkdirSync(dirname(input.out_path), { recursive: true });
    const r = await runCmd(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', input.out_path], { timeoutMs: 300_000, signal: ctx?.signal });
    if (r.code !== 0) throw new AdapterError('provider', `ffmpeg ghép video lỗi: ${r.stderr.slice(-300)}`);
    const info = await probeMedia(input.out_path);
    return { duration_ms: info.duration_ms, width: info.width, height: info.height, has_audio: info.has_audio, subtitle_bounds_ok: boundsOk, segments: meta };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function checkEncoder(): Promise<{ ok: boolean; message: string }> {
  const ffmpeg = findBinary('ffmpeg');
  const ffprobe = findBinary('ffprobe');
  if (!ffmpeg || !ffprobe) return { ok: false, message: 'Máy chưa có ffmpeg/ffprobe' };
  try {
    const r = await runCmd(ffmpeg, ['-hide_banner', '-encoders'], { timeoutMs: 20_000 });
    const ok = /libx264/.test(r.stdout) && /\baac\b/.test(r.stdout);
    return { ok, message: ok ? `ffmpeg tại ${ffmpeg} có libx264 và aac` : 'ffmpeg thiếu bộ mã libx264 hoặc aac' };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export const localRenderAdapter: Adapter = {
  id: 'local_render',
  label: 'Dựng video tại máy (ffmpeg)',
  is_mock: false,
  declared: ['render'] as Capability[],
  async test() {
    const c = await checkEncoder();
    return { render: { supported: c.ok, verified: c.ok, message: c.message } };
  },
  estimate() {
    return { amount_minor: 0, currency: 'VND', basis: 'Chạy trên máy, không tính phí' };
  },
  async invoke(cap, input: LocalRenderIn, ctx): Promise<AdapterResult<LocalRenderOut>> {
    if (cap !== 'render') throw new AdapterError('not_supported', 'local_render chỉ hỗ trợ dựng video');
    if (!input?.out_path) throw new AdapterError('input', 'Thiếu out_path');
    const out = await renderLocal(input, ctx);
    return { state: 'ok', output: out, provider_request_id: null, cost: { actual_minor: 0, currency: 'VND', note: 'Chạy trên máy' } };
  },
};
