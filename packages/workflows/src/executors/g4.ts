/**
 * Executor của nhóm G4 (Xưởng sản xuất): brief → kịch bản → cảnh → giọng → dựng → QA → gửi duyệt.
 * Mỗi executor idempotent theo run_id + step_key + attempt; cảnh không đổi được tái sử dụng (so hash cấu hình).
 */
import { existsSync, statSync } from 'node:fs';
import { AdapterError, blackRatio, probeMedia, renderCardPng, type CardStyle } from '@tva/adapters';
import {
  assertTransition,
  buildReport,
  checksumFile,
  DEFAULT_RUBRIC,
  DomainError,
  emit,
  hashObject,
  machineChecks,
  objectExists,
  one,
  putObject,
  q,
  storagePath,
  submitVersionForReview,
  type QaCheck,
} from '@tva/domain';
import { createVideoRecord, estimateSpeechMs, setVideoProgress } from '../../../domain/src/services/groups/g4-video';
import { checkAssetUsage } from '../../../domain/src/services/groups/g6-assets';
import { registerExecutor, type ExecutorContext } from '../executors';

type ScriptScene = { order: number; dialogue: string; visual_prompt: string; duration_s?: number | null };
type ScriptContent = { hook?: string; scenes: ScriptScene[]; cta?: string; caption?: string; source: 'llm' | 'manual' | 'mock'; model?: string; note?: string; idem?: string; subtitle_sync_required?: boolean };

const S = (ctx: ExecutorContext) => (ctx.run.config_snapshot?.style?.resolved ?? {}) as Record<string, any>;

export function cardStyleFrom(resolved: Record<string, any>): CardStyle {
  return {
    width: Number(resolved['output.width'] ?? 1080),
    height: Number(resolved['output.height'] ?? 1920),
    palette: Array.isArray(resolved['visual.palette']) ? resolved['visual.palette'] : undefined,
    font: resolved['text.font'] ?? 'Inter',
    size_px: Number(resolved['text.size_px'] ?? 64),
    accent_color: resolved['text.accent_color'],
    safe_zone_pct: Number(resolved['text.safe_zone_pct'] ?? 10),
    position: resolved['text.position'] ?? 'bottom',
    subtitles: resolved['text.subtitles'] !== false,
  };
}

function videoIdOf(ctx: ExecutorContext): string {
  const id = ctx.run.video_id ?? ctx.outputs.brief?.video_id;
  if (!id) throw new DomainError('business_rule', 'Lần chạy chưa gắn video');
  return id;
}

async function loadVideo(ctx: ExecutorContext) {
  const v = await one<any>(ctx.db, `select * from videos where id = $1 and workspace_id = $2`, [videoIdOf(ctx), ctx.workspace_id]);
  if (!v) throw new DomainError('not_found', 'Video không tồn tại');
  return v;
}

async function currentRevision(ctx: ExecutorContext, videoId: string, order: number) {
  const r = await one<any>(
    ctx.db,
    `select sr.*, s.id as scene_id from scenes s join scene_revisions sr on sr.id = s.current_revision_id
      where s.video_id = $1 and s.workspace_id = $2 and s.order_index = $3`,
    [videoId, ctx.workspace_id, order],
  );
  if (!r) throw new AdapterError('input', `Cảnh ${order} chưa có nội dung (cần chạy bước kịch bản)`);
  return r;
}

function headlineFor(order: number, title: string, dialogue: string): string {
  if (order === 1) return title;
  const first = (dialogue ?? '').split(/[.!?:;]/)[0].trim();
  const words = first.split(/\s+/);
  return words.length > 9 ? words.slice(0, 9).join(' ') + '…' : first || `Cảnh ${order}`;
}

/* ------------------------------ brief.prepare ------------------------------ */
registerExecutor('brief.prepare', {
  run: async (ctx) => {
    const ws = ctx.workspace_id;
    let videoId = ctx.run.video_id;
    if (!videoId) {
      const existing = await one<{ id: string }>(ctx.db, `select id from videos where workspace_id = $1 and provenance->>'created_by_run' = $2`, [ws, ctx.run.id]);
      if (existing) videoId = existing.id;
      else {
        const task = ctx.run.task_id ? await one<any>(ctx.db, `select * from tasks where id = $1 and workspace_id = $2`, [ctx.run.task_id, ws]) : null;
        const brief = (ctx.run.config_snapshot?.brief ?? task?.brief_snapshot ?? {}) as Record<string, any>;
        const channelId = (ctx.run.config_snapshot?.extra as any)?.channel_id ?? task?.channel_ids?.[0];
        if (!channelId) throw new AdapterError('input', 'Không xác định được kênh đích cho video');
        const created = await createVideoRecord(ctx.db, ws, {
          title: String(brief.title ?? task?.title ?? 'Video mới'),
          goal: brief.goal ?? null,
          channel_id: channelId,
          agent_id: ctx.run.agent_id,
          opportunity_id: task?.opportunity_id ?? null,
          task_id: task?.id ?? null,
          style_version_id: ctx.run.config_snapshot?.style?.style_version_id ?? null,
          brief,
          stage: 'script',
          created_by: ctx.run.created_by,
          provenance: { created_by_run: ctx.run.id, task_id: task?.id ?? null, opportunity_id: task?.opportunity_id ?? null },
        });
        videoId = created.id;
      }
      await q(ctx.db, `update runs set video_id = $2, updated_at = now() where id = $1 and video_id is null`, [ctx.run.id, videoId]);
    }
    await setVideoProgress(ctx.db, ws, videoId, { stage: 'script', exec_state: 'running' });
    const v = await one<any>(ctx.db, `select id, title, brief, goal from videos where id = $1`, [videoId]);
    return { output: { video_id: videoId, title: v.title, brief: v.brief, goal: v.goal } };
  },
});

/* ------------------------------ script.write ------------------------------ */
function mockScript(title: string, brief: Record<string, any>, cta: string): ScriptContent {
  const topic = String(brief.topic ?? title);
  return {
    hook: title,
    scenes: [
      { order: 1, dialogue: `${title}. Đây là điều nhiều chủ doanh nghiệp đang tìm cách làm tốt hơn.`, visual_prompt: `Thẻ mở đầu: ${title}` },
      { order: 2, dialogue: `Bước đầu tiên: chọn một việc lặp lại nhiều nhất trong tuần liên quan tới ${topic}.`, visual_prompt: 'Minh hoạ danh sách công việc lặp lại' },
      { order: 3, dialogue: 'Tiếp theo: viết quy trình ngắn gọn để AI hoặc nhân sự làm theo từng bước.', visual_prompt: 'Minh hoạ quy trình ba bước' },
      { order: 4, dialogue: cta, visual_prompt: 'Thẻ kêu gọi hành động' },
    ],
    cta,
    caption: `${title} #doanhnghiep #AI`,
    source: 'mock',
    note: 'Kịch bản mẫu do adapter mô phỏng tạo, không phải AI thật',
  };
}

const SCRIPT_SCHEMA = {
  type: 'object',
  properties: {
    hook: { type: 'string' },
    scenes: {
      type: 'array',
      items: { type: 'object', properties: { dialogue: { type: 'string' }, visual_prompt: { type: 'string' }, duration_s: { type: 'number' } }, required: ['dialogue', 'visual_prompt'] },
    },
    cta: { type: 'string' },
    caption: { type: 'string' },
  },
  required: ['scenes'],
};

async function skillInstructions(ctx: ExecutorContext): Promise<string> {
  const ids = (ctx.run.config_snapshot?.skills ?? []).map((s) => s.id);
  if (!ids.length) return '';
  const rows = await q<{ name: string; instructions: string }>(ctx.db, `select s.name, sv.instructions from skill_versions sv join skills s on s.id = sv.skill_id where sv.id = any($1) and sv.workspace_id = $2`, [ids, ctx.workspace_id]);
  return rows.map((r) => `### ${r.name}\n${r.instructions}`).join('\n\n');
}

registerExecutor('script.write', {
  canRunWithoutCapability: async (ctx) => {
    const vid = ctx.run.video_id ?? ctx.outputs.brief?.video_id;
    if (!vid) return false;
    const r = await one<{ source: string }>(ctx.db, `select sr.content->>'source' as source from videos v join script_revisions sr on sr.id = v.current_script_revision_id where v.id = $1`, [vid]);
    return r?.source === 'manual';
  },
  estimateInput: async (ctx) => ({ step_key: ctx.step_key, purpose: 'Viết kịch bản' }),
  run: async (ctx) => {
    const ws = ctx.workspace_id;
    const video = await loadVideo(ctx);
    const style = S(ctx);
    const brief = { ...(video.brief ?? {}), ...((ctx.run.config_snapshot?.brief as any) ?? {}) };
    const cta = String(brief.cta ?? style['content.cta'] ?? 'Theo dõi kênh để xem tiếp');
    const cur = video.current_script_revision_id ? await one<any>(ctx.db, `select * from script_revisions where id = $1`, [video.current_script_revision_id]) : null;
    let revisionId: string;
    let content: ScriptContent;
    let cost: number | null | undefined;
    let providerRequestId: string | null | undefined;
    const sameAttempt = await one<any>(ctx.db, `select * from script_revisions where video_id = $1 and content->>'idem' = $2`, [video.id, ctx.idempotency_key]);
    if (cur && cur.content?.source === 'manual') {
      revisionId = cur.id;
      content = cur.content;
    } else if (sameAttempt) {
      revisionId = sameAttempt.id;
      content = sameAttempt.content;
    } else {
      if (!ctx.adapter) throw new DomainError('capability_missing', 'Chưa có bộ sinh văn bản và chưa có kịch bản do người viết');
      const instructions = await skillInstructions(ctx);
      const target = Number(style['output.target_duration_s'] ?? 45);
      const prompt = [
        'Viết kịch bản video dọc 9:16 bằng tiếng Việt có dấu cho mạng xã hội.',
        `Tiêu đề: ${video.title}`,
        brief.topic ? `Chủ đề: ${brief.topic}` : '',
        video.goal || brief.goal ? `Mục tiêu: ${video.goal ?? brief.goal}` : '',
        brief.audience ? `Khán giả: ${brief.audience}` : '',
        `Kiểu mở đầu: ${style['content.hook_type'] ?? 'question'}; cấu trúc: ${style['content.narrative'] ?? 'problem_solution'}.`,
        `Thời lượng mục tiêu khoảng ${target} giây, chia 3 đến 6 cảnh; mỗi cảnh một lời thoại ngắn và một mô tả hình.`,
        `Kết thúc bằng lời kêu gọi: ${cta}.`,
        'Không bịa số liệu, không hứa thu nhập, không dùng gạch ngang dài.',
        instructions ? `Quy tắc skill:\n${instructions}` : '',
      ].filter(Boolean).join('\n');
      const res = await ctx.adapter.invoke('generate_text', { prompt, json_schema: SCRIPT_SCHEMA, step_key: ctx.step_key }, { workspace_id: ws, idempotency_key: ctx.idempotency_key, signal: ctx.signal });
      cost = res.cost?.actual_minor;
      providerRequestId = res.provider_request_id;
      let parsed: any = res.output?.json ?? null;
      if (!parsed && typeof res.output?.text === 'string') {
        try {
          parsed = JSON.parse(res.output.text.replace(/^```(json)?|```$/g, '').trim());
        } catch {
          parsed = null;
        }
      }
      if (ctx.adapter.is_mock && !parsed?.scenes) content = mockScript(video.title, brief, cta);
      else {
        const list = Array.isArray(parsed?.scenes) ? parsed.scenes.filter((s: any) => s?.dialogue) : [];
        if (list.length < 3) throw new AdapterError('provider', 'Kịch bản trả về không đủ 3 cảnh hoặc sai cấu trúc');
        content = {
          hook: parsed.hook,
          scenes: list.slice(0, 6).map((s: any, i: number) => ({ order: i + 1, dialogue: String(s.dialogue).trim(), visual_prompt: String(s.visual_prompt ?? '').trim(), duration_s: s.duration_s ?? null })),
          cta: parsed.cta ?? cta,
          caption: parsed.caption ?? video.title,
          source: 'llm',
          model: res.output?.model,
        };
      }
      content.idem = ctx.idempotency_key;
      const n = await one<{ n: number }>(ctx.db, `select coalesce(max(revision_number),0)+1 n from script_revisions where video_id = $1`, [video.id]);
      const r = await one<{ id: string }>(ctx.db, `insert into script_revisions (workspace_id, video_id, revision_number, content, created_by) values ($1,$2,$3,$4,$5) returning id`, [ws, video.id, n!.n, JSON.stringify(content), ctx.run.created_by]);
      revisionId = r!.id;
    }
    // cảnh: giữ revision nếu lời thoại và prompt không đổi; ngược lại tạo revision mới
    const rate = Number(style['audio.speech_rate'] ?? 1);
    for (const sc of content.scenes) {
      const scene = await one<{ id: string; current_revision_id: string | null }>(
        ctx.db,
        `insert into scenes (workspace_id, video_id, order_index) values ($1,$2,$3)
         on conflict (video_id, order_index) do update set updated_at = now() returning id, current_revision_id`,
        [ws, video.id, sc.order],
      );
      const curRev = scene!.current_revision_id ? await one<any>(ctx.db, `select * from scene_revisions where id = $1`, [scene!.current_revision_id]) : null;
      if (curRev && curRev.dialogue === sc.dialogue && (curRev.prompt ?? '') === (sc.visual_prompt ?? '')) continue;
      const mine = await one<{ id: string }>(ctx.db, `select id from scene_revisions where scene_id = $1 and run_id = $2 and dialogue = $3`, [scene!.id, ctx.run.id, sc.dialogue]);
      let revId = mine?.id;
      if (!revId) {
        const n = await one<{ n: number }>(ctx.db, `select coalesce(max(revision_number),0)+1 n from scene_revisions where scene_id = $1`, [scene!.id]);
        const r = await one<{ id: string }>(
          ctx.db,
          `insert into scene_revisions (workspace_id, scene_id, revision_number, duration_ms, dialogue, prompt, status, run_id, created_by)
           values ($1,$2,$3,$4,$5,$6,'pending',$7,$8) returning id`,
          [ws, scene!.id, n!.n, sc.duration_s ? Math.round(sc.duration_s * 1000) : estimateSpeechMs(sc.dialogue, rate), sc.dialogue, sc.visual_prompt, ctx.run.id, ctx.run.created_by],
        );
        revId = r!.id;
      }
      await q(ctx.db, `update scenes set current_revision_id = $2, updated_at = now() where id = $1`, [scene!.id, revId]);
    }
    await q(ctx.db, `update videos set current_script_revision_id = $2, stage = 'assets', updated_at = now() where id = $1`, [video.id, revisionId]);
    return {
      output: { script_revision_id: revisionId, source: content.source, scenes: content.scenes.map((s) => ({ order: s.order, dialogue: s.dialogue })), caption: content.caption ?? null },
      scene_count: content.scenes.length,
      actual_cost_minor: cost ?? null,
      provider_request_id: providerRequestId ?? null,
    };
  },
});

/* ------------------------------ cảnh ------------------------------ */
function sceneKey(ws: string, videoId: string, order: number, rev: number, ext: string) {
  return `ws/${ws}/videos/${videoId}/scenes/${order}-r${rev}.${ext}`;
}

async function sceneCard(ctx: ExecutorContext, opts: { note?: string | null } = {}) {
  const video = await loadVideo(ctx);
  const order = ctx.scene_order!;
  const rev = await currentRevision(ctx, video.id, order);
  const style = cardStyleFrom(S(ctx));
  const headline = headlineFor(order, video.title, rev.dialogue);
  const hash = hashObject({ k: 'card', headline, style, note: opts.note ?? null });
  if (rev.status === 'ready' && rev.config_hash === hash && rev.output_key && objectExists(rev.output_key)) {
    return { output: { scene_revision_id: rev.id, output_key: rev.output_key, reused: true } };
  }
  await setVideoProgress(ctx.db, ctx.workspace_id, video.id, { stage: 'generating' });
  const png = await renderCardPng({ headline, label: `Cảnh ${order}`, style, note: opts.note ?? null });
  const key = sceneKey(ctx.workspace_id, video.id, order, rev.revision_number, 'png');
  const put = await putObject(key, png);
  await q(ctx.db, `update scene_revisions set output_key = $2, output_checksum = $3, config_hash = $4, status = 'ready', run_id = coalesce(run_id, $5), error = null, updated_at = now() where id = $1`, [rev.id, key, put.checksum, hash, ctx.run.id]);
  return { output: { scene_revision_id: rev.id, output_key: key, placeholder: !!opts.note } };
}

registerExecutor('scene.card', { run: (ctx) => sceneCard(ctx) });

function mediaSceneExecutor(cap: 'generate_image' | 'generate_video', ext: string) {
  return {
    estimateInput: async (ctx: ExecutorContext) => {
      const vid = videoIdOf(ctx);
      const rev = await currentRevision(ctx, vid, ctx.scene_order!);
      return { prompt: rev.prompt, step_key: ctx.step_key };
    },
    run: async (ctx: ExecutorContext) => {
      const video = await loadVideo(ctx);
      const order = ctx.scene_order!;
      const rev = await currentRevision(ctx, video.id, order);
      const style = cardStyleFrom(S(ctx));
      const hash = hashObject({ k: cap, prompt: rev.prompt, w: style.width, h: style.height, provider: ctx.connection?.provider });
      if (rev.status === 'ready' && rev.config_hash === hash && rev.output_key && objectExists(rev.output_key)) {
        return { output: { scene_revision_id: rev.id, output_key: rev.output_key, reused: true } };
      }
      await setVideoProgress(ctx.db, ctx.workspace_id, video.id, { stage: 'generating' });
      await q(ctx.db, `update scene_revisions set status = 'generating', updated_at = now() where id = $1`, [rev.id]);
      const key = sceneKey(ctx.workspace_id, video.id, order, rev.revision_number, ext);
      const res = await ctx.adapter!.invoke(cap, { prompt: rev.prompt, width: style.width, height: style.height, duration_s: Math.round((rev.duration_ms ?? 3000) / 1000), out_key: key, out_path: storagePath(key), step_key: ctx.step_key }, { workspace_id: ctx.workspace_id, idempotency_key: ctx.idempotency_key, signal: ctx.signal });
      if (existsSync(storagePath(key))) {
        const checksum = await checksumFile(storagePath(key));
        await q(ctx.db, `update scene_revisions set output_key = $2, output_checksum = $3, config_hash = $4, status = 'ready', error = null, updated_at = now() where id = $1`, [rev.id, key, checksum, hash]);
        return { output: { scene_revision_id: rev.id, output_key: key }, actual_cost_minor: res.cost?.actual_minor ?? null, provider_request_id: res.provider_request_id };
      }
      // Adapter mô phỏng không sinh file: dùng thẻ chữ thay thế, gắn nhãn rõ
      const note = ctx.adapter!.is_mock ? 'Ảnh mô phỏng (Demo), chưa phải ảnh AI thật' : 'Nhà cung cấp chưa trả file, dùng thẻ chữ thay thế';
      const png = await renderCardPng({ headline: headlineFor(order, video.title, rev.dialogue), label: `Cảnh ${order}`, style, note });
      const pkey = sceneKey(ctx.workspace_id, video.id, order, rev.revision_number, 'png');
      const put = await putObject(pkey, png);
      await q(ctx.db, `update scene_revisions set output_key = $2, output_checksum = $3, config_hash = $4, status = 'ready', error = $5, updated_at = now() where id = $1`, [rev.id, pkey, put.checksum, hash, JSON.stringify({ placeholder: true, note })]);
      return { output: { scene_revision_id: rev.id, output_key: pkey, placeholder: true, note }, actual_cost_minor: res.cost?.actual_minor ?? null, provider_request_id: res.provider_request_id };
    },
  };
}
registerExecutor('scene.image', mediaSceneExecutor('generate_image', 'png'));
registerExecutor('scene.video', mediaSceneExecutor('generate_video', 'mp4'));

/* ------------------------------ giọng đọc ------------------------------ */
registerExecutor('audio.tts', {
  estimateInput: async (ctx) => {
    const rev = await currentRevision(ctx, videoIdOf(ctx), ctx.scene_order!);
    return { text: rev.dialogue, step_key: ctx.step_key };
  },
  run: async (ctx) => {
    const video = await loadVideo(ctx);
    const order = ctx.scene_order!;
    const rev = await currentRevision(ctx, video.id, order);
    const style = S(ctx);
    const rate = Number(style['audio.speech_rate'] ?? 1);
    const voice = (style['audio.voice_name'] as string) ?? null;
    const hash = hashObject({ k: 'tts', text: rev.dialogue, rate, voice, provider: ctx.connection?.provider });
    const audio = rev.audio ?? {};
    if (audio.hash === hash && (audio.key ? objectExists(audio.key) : audio.placeholder)) {
      return { output: { scene_revision_id: rev.id, audio_key: audio.key ?? null, duration_ms: audio.duration_ms, reused: true } };
    }
    const key = sceneKey(ctx.workspace_id, video.id, order, rev.revision_number, 'm4a');
    const res = await ctx.adapter!.invoke('tts', { text: rev.dialogue, voice, rate, out_key: key, out_path: storagePath(key), step_key: ctx.step_key }, { workspace_id: ctx.workspace_id, idempotency_key: ctx.idempotency_key, signal: ctx.signal });
    const hasFile = existsSync(storagePath(key));
    const dur = hasFile ? (res.output?.duration_ms ?? (await probeMedia(storagePath(key))).duration_ms) : null;
    const next = hasFile
      ? { key, duration_ms: dur, checksum: await checksumFile(storagePath(key)), hash, provider: ctx.connection?.provider, voice: res.output?.voice ?? voice }
      : { key: null, duration_ms: estimateSpeechMs(rev.dialogue, rate), hash, provider: ctx.connection?.provider, placeholder: true, note: 'Giọng mô phỏng (Demo): không có file, dựng bằng khoảng lặng' };
    const durationMs = Math.max(rev.duration_ms ?? 0, (next.duration_ms ?? 0) + 350);
    await q(ctx.db, `update scene_revisions set audio = $2, duration_ms = $3, updated_at = now() where id = $1`, [rev.id, JSON.stringify(next), durationMs]);
    return { output: { scene_revision_id: rev.id, audio_key: next.key, duration_ms: next.duration_ms, placeholder: !hasFile }, actual_cost_minor: res.cost?.actual_minor ?? null, provider_request_id: res.provider_request_id };
  },
});

/* ------------------------------ dựng ------------------------------ */
async function scriptScenesCount(ctx: ExecutorContext, video: any): Promise<number> {
  const s = video.current_script_revision_id ? await one<{ content: ScriptContent }>(ctx.db, `select content from script_revisions where id = $1`, [video.current_script_revision_id]) : null;
  return s?.content?.scenes?.length ?? 0;
}

registerExecutor('video.render', {
  estimateInput: async (ctx) => ({ step_key: ctx.step_key, scenes: ctx.outputs.script?.scene_count ?? null }),
  run: async (ctx) => {
    const ws = ctx.workspace_id;
    const video = await loadVideo(ctx);
    const n = await scriptScenesCount(ctx, video);
    if (!n) throw new AdapterError('input', 'Video chưa có kịch bản');
    const revs: any[] = [];
    for (let i = 1; i <= n; i++) {
      const r = await currentRevision(ctx, video.id, i);
      if (r.status !== 'ready') throw new AdapterError('input', `Cảnh ${i} chưa sẵn sàng (${r.status})`);
      revs.push(r);
    }
    const script = await one<{ content: ScriptContent }>(ctx.db, `select content from script_revisions where id = $1`, [video.current_script_revision_id]);
    const style = S(ctx);
    // Tài nguyên hạn chế, hết hạn hoặc không cho phép trên kênh đích phải chặn nhiệm vụ và nêu lý do (đặc tả mục 14)
    const assetIds = [...new Set([
      ...revs.flatMap((r) => (r.asset_refs ?? []) as string[]),
      ...[style['character.character_asset_id'], style['character.voice_asset_id'], style['audio.voice_asset_id']].filter((x): x is string => typeof x === 'string' && x.length > 0),
    ])];
    if (assetIds.length) {
      const checks = await checkAssetUsage(ctx.db, ws, assetIds, video.channel_id);
      const blocked = checks.filter((c) => !c.usable);
      if (blocked.length) throw new AdapterError('input', `Tài nguyên không được phép dùng: ${blocked.map((b) => b.blockers.join('; ')).join(' | ')}`);
    }
    let version = await one<any>(ctx.db, `select * from video_versions where workspace_id = $1 and run_id = $2`, [ws, ctx.run.id]);
    if (!version) {
      const num = await one<{ n: number }>(ctx.db, `select coalesce(max(version_number),0)+1 n from video_versions where video_id = $1`, [video.id]);
      const label = ctx.run.kind === 'scene_regenerate' ? `Tạo lại cảnh ${ctx.run.config_snapshot?.scene_order ?? ''}`.trim() : 'Bản dựng tự động';
      version = await one<any>(
        ctx.db,
        `insert into video_versions (workspace_id, video_id, version_number, label, status, caption, script_revision_id, scene_revision_ids, run_id, resolved_config, is_demo, created_by)
         values ($1,$2,$3,$4,'rendering',$5,$6,$7,$8,$9,$10,$11) returning *`,
        [ws, video.id, num!.n, label, script?.content?.caption ?? video.title, video.current_script_revision_id, revs.map((r) => r.id), ctx.run.id, JSON.stringify(style), video.is_demo, ctx.run.created_by],
      );
    }
    await q(ctx.db, `update videos set current_version_id = $2, stage = 'editing', updated_at = now() where id = $1`, [video.id, version.id]);
    const outKey = `ws/${ws}/videos/${video.id}/v${version.version_number}.mp4`;
    const thumbKey = `ws/${ws}/videos/${video.id}/v${version.version_number}.jpg`;
    const res = await ctx.adapter!.invoke(
      'render',
      {
        scenes: revs.map((r, i) => ({
          order: i + 1,
          text: r.dialogue ?? '',
          headline: headlineFor(i + 1, video.title, r.dialogue),
          image_path: r.output_key && objectExists(r.output_key) ? storagePath(r.output_key) : null,
          audio_path: r.audio?.key && objectExists(r.audio.key) ? storagePath(r.audio.key) : null,
          duration_ms: r.duration_ms,
        })),
        width: Number(style['output.width'] ?? 1080),
        height: Number(style['output.height'] ?? 1920),
        fps: 30,
        out_key: outKey,
        out_path: storagePath(outKey),
        thumb_path: storagePath(thumbKey),
        style: cardStyleFrom(style),
        step_key: ctx.step_key,
      },
      { workspace_id: ws, idempotency_key: ctx.idempotency_key, signal: ctx.signal },
    );
    const has = existsSync(storagePath(outKey));
    const checksum = has ? await checksumFile(storagePath(outKey)) : null;
    await q(
      ctx.db,
      `update video_versions set media_key = $2, checksum = $3, duration_ms = $4, width = $5, height = $6, thumbnail_key = $7, status = 'checking', updated_at = now() where id = $1`,
      [version.id, has ? outKey : null, checksum, res.output?.duration_ms ?? revs.reduce((s, r) => s + (r.duration_ms ?? 0), 0), res.output?.width ?? null, res.output?.height ?? null, existsSync(storagePath(thumbKey)) ? thumbKey : null],
    );
    if (video.thumbnail_url == null && existsSync(storagePath(thumbKey))) await q(ctx.db, `update videos set thumbnail_url = $2 where id = $1`, [video.id, thumbKey]);
    await q(ctx.db, `update videos set stage = 'checking', updated_at = now() where id = $1`, [video.id]);
    return {
      output: {
        video_version_id: version.id,
        version_number: version.version_number,
        media_key: has ? outKey : null,
        size_bytes: has ? statSync(storagePath(outKey)).size : null,
        duration_ms: res.output?.duration_ms ?? null,
        subtitle_bounds_ok: res.output?.subtitle_bounds_ok ?? null,
        mock: !has,
      },
      actual_cost_minor: res.cost?.actual_minor ?? null,
      provider_request_id: res.provider_request_id,
    };
  },
});

/* ------------------------------ QA ------------------------------ */
registerExecutor('qa.check', {
  run: async (ctx) => {
    const ws = ctx.workspace_id;
    const versionId = ctx.outputs.render?.video_version_id ?? (await loadVideo(ctx)).current_version_id;
    const v = await one<any>(ctx.db, `select * from video_versions where id = $1 and workspace_id = $2`, [versionId, ws]);
    if (!v) throw new AdapterError('input', 'Không thấy phiên bản để kiểm tra');
    const path = v.media_key ? storagePath(v.media_key) : null;
    const info = path ? await probeMedia(path) : { readable: false, duration_ms: null, width: null, height: null, has_audio: false, has_video: false };
    const black = path && info.readable ? await blackRatio(path, info.duration_ms) : null;
    const dup = v.checksum ? await one<{ id: string }>(ctx.db, `select id from video_versions where workspace_id = $1 and checksum = $2 and id <> $3 limit 1`, [ws, v.checksum, v.id]) : null;
    const style = (v.resolved_config ?? {}) as Record<string, any>;
    const target = Number(style['output.target_duration_s'] ?? 45);
    const checks: QaCheck[] = machineChecks(
      {
        readable: info.readable,
        duration_ms: info.duration_ms,
        width: info.width,
        height: info.height,
        has_audio: info.readable ? info.has_audio : null,
        black_ratio: black,
        subtitles_in_safe_zone: ctx.outputs.render?.subtitle_bounds_ok ?? null,
        duplicate_of: dup?.id ?? null,
      },
      { aspect_ratio: String(style['output.aspect_ratio'] ?? '9:16'), min_duration_s: 3, max_duration_s: Math.max(180, target * 3) },
    );
    for (const r of DEFAULT_RUBRIC) checks.push({ key: r.key, label: r.label, kind: 'rubric', status: 'unknown', severity: 'warning', detail: 'Chưa có người hoặc AI chấm theo rubric' });
    const report = { ...buildReport(checks), mock_media: !v.media_key, file: info.readable ? { duration_ms: info.duration_ms, width: info.width, height: info.height, has_audio: info.has_audio } : null };
    const next = report.blockers.length ? 'failed' : 'review_required';
    if (v.status !== next) assertTransition('video_version', v.status, next);
    await q(ctx.db, `update video_versions set qa_report = $2, status = $3, updated_at = now() where id = $1`, [v.id, JSON.stringify(report), next]);
    await setVideoProgress(ctx.db, ws, v.video_id, report.blockers.length ? { stage: 'checking', exec_state: 'failed' } : { stage: 'checking' });
    await emit(ctx.db, ws, 'video.qa_completed', { video_version_id: v.id, blockers: report.blockers.length, warnings: report.warnings.length });
    return { output: { video_version_id: v.id, blockers: report.blockers.length, warnings: report.warnings.length, passed: report.passed, total: report.total } };
  },
});

/* ------------------------------ gửi duyệt ------------------------------ */
registerExecutor('review.submit', {
  run: async (ctx) => {
    const ws = ctx.workspace_id;
    const versionId = ctx.outputs.qa?.video_version_id ?? ctx.outputs.render?.video_version_id;
    const v = await one<any>(ctx.db, `select id, video_id, qa_report from video_versions where id = $1 and workspace_id = $2`, [versionId, ws]);
    if (!v) throw new AdapterError('input', 'Không thấy phiên bản để gửi duyệt');
    if ((v.qa_report?.blockers?.length ?? 0) > 0) {
      await setVideoProgress(ctx.db, ws, v.video_id, { exec_state: 'failed' });
      throw new DomainError('business_rule', `Video còn ${v.qa_report.blockers.length} lỗi chặn từ kiểm tra chất lượng, không vào hàng duyệt`);
    }
    const policy = ((ctx.run.config_snapshot?.agent as any)?.approval_policy ?? {}) as { reviewer_ids?: string[]; sla_hours?: number };
    const a = await submitVersionForReview(ctx.db, ws, v.id, { actor_type: 'worker', reviewer_id: policy.reviewer_ids?.[0] ?? null, sla_hours: policy.sla_hours ?? 24 });
    // yêu cầu duyệt còn chờ của phiên bản cũ không còn ý nghĩa; phê duyệt đã quyết định giữ nguyên lịch sử
    const older = await q<{ id: string }>(ctx.db, `select id from video_versions where video_id = $1 and id <> $2`, [v.video_id, v.id]);
    for (const o of older) {
      await q(ctx.db, `update approvals set decision = 'invalidated', invalidated_at = now(), invalidated_reason = 'Đã có phiên bản mới thay thế', updated_at = now()
                        where workspace_id = $1 and subject_type = 'video_version' and subject_id = $2 and decision = 'pending'`, [ws, o.id]);
    }
    return { output: { approval_id: a.id, video_version_id: v.id }, gate_reached: true };
  },
});

export {};
