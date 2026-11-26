import type { Adapter } from './contract';
import { localRenderAdapter } from './local/render';
import { macosTtsAdapter } from './local/tts';

/**
 * Adapter chạy tại máy (nhóm G4): dựng video bằng ffmpeg, đọc giọng bằng TTS macOS.
 * Đây là adapter thật (is_mock = false), chi phí 0 VND.
 */
export const localAdapters: Adapter[] = [localRenderAdapter, macosTtsAdapter];

export { localRenderAdapter, renderLocal, type LocalRenderIn, type LocalRenderOut, type LocalRenderScene } from './local/render';
export { macosTtsAdapter, ttsLocal, type LocalTtsIn, type LocalTtsOut } from './local/tts';
export { renderCardPng, overlaySubtitle, wrapText, toJpegThumb, fontFamily, type CardStyle } from './local/card';
export { probeMedia, blackRatio, findBinary, runCmd, type MediaInfo } from './local/util';
