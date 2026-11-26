import type { ClientBase } from 'pg';
import { localAdapters, renderCardPng, toJpegThumb } from '@tva/adapters';
import { putObject, SYSTEM_STYLE_DEFAULTS } from '@tva/domain';
import { PRESET_WORKFLOWS } from '@tva/workflows';
import { AGENTS, AGENT_CONFIG_V1, CHANNELS, DEMO_VIDEOS, OPPS, USERS, demoId, versionId, videoCode, videoId, type DemoVideo } from './ids';
import type { SeedFn } from './types';

/**
 * Seed nhóm G4 (Xưởng sản xuất): 20 video demo theo DEMO_VIDEOS với kịch bản, cảnh, phiên bản,
 * lần chạy và sổ chi phí mô phỏng. Không có file media thật: media_key null, UI hiện "Chưa có file video (Demo)".
 * Thumbnail là thẻ chữ có nhãn Demo.
 */

async function seedLocalConnections(c: ClientBase, ws: string, isDemo: boolean, managerId: string | null) {
  const now = new Date().toISOString();
  for (const a of localAdapters) {
    const exists = await c.query(`select 1 from connections where workspace_id = $1 and provider = $2`, [ws, a.id]);
    if (exists.rowCount) continue;
    const r = await a.test({ workspace_id: ws });
    const caps = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { ...v, checked_at: now }]));
    const verified = Object.values(r).some((v) => v?.verified);
    await c.query(
      `insert into connections (workspace_id, provider, account_label, capabilities, status, is_mock, is_demo, last_checked_at, last_check_result, manager_user_id)
       values ($1,$2,$3,$4,$5,false,$6,now(),$4,$7)`,
      [ws, a.id, a.label, JSON.stringify(caps), verified ? 'connected' : 'not_connected', isDemo, managerId],
    );
  }
}

const SCRIPTS: Record<string, string[]> = {
  talking_head: [
    'Nhiều chủ doanh nghiệp vẫn tự làm những việc mà AI có thể hỗ trợ.',
    'Việc đầu tiên: tổng hợp thông tin và báo cáo hằng ngày.',
    'Việc thứ hai: soạn nháp nội dung cho nhiều kênh.',
    'Việc thứ ba: tóm tắt cuộc họp và giao việc tiếp theo.',
    'Theo dõi kênh để xem cách làm chi tiết từng bước.',
  ],
  news_short: [
    'Tin AI tuần này có vài điểm chủ doanh nghiệp nên chú ý.',
    'Các công cụ tạo nội dung tiếp tục cập nhật tính năng mới.',
    'Điều quan trọng là thử trên một quy trình nhỏ trước.',
    'Ghi lại kết quả để quyết định có mở rộng hay không.',
    'Theo dõi kênh để nhận bản tin tuần sau.',
  ],
  short_film: [
    'Tám giờ sáng, trưởng phòng mở máy và thấy bản tóm tắt việc hôm nay.',
    'Cuộc họp mười giờ được ghi lại và chia việc ngay sau khi kết thúc.',
    'Buổi chiều, đội nhóm chỉ tập trung vào khách hàng quan trọng.',
    'Một ngày làm việc gọn hơn nhờ quy trình rõ ràng.',
    'Bạn muốn ngày làm việc của đội mình thế nào?',
  ],
  product_review: [
    'Hôm nay thử ghi âm cuộc họp và xem biên bản tạo ra thế nào.',
    'Bật máy, đặt giữa bàn và họp như bình thường.',
    'Sau buổi họp, bản ghi được chuyển thành văn bản để rà lại.',
    'Điểm cần lưu ý: phòng ồn thì nên đặt máy gần người nói.',
    'Xem bản ghi mẫu ở phần bình luận.',
  ],
  tutorial: [
    'Hướng dẫn nhanh trong ba bước.',
    'Bước một: mở bản ghi cần xuất.',
    'Bước hai: chọn định dạng và kiểm tra nội dung.',
    'Bước ba: lưu và gửi cho người liên quan.',
    'Lưu video này để làm theo khi cần.',
  ],
};

const MOCK_PRICE = { generate_text: 500, tts: 1000, render: 2000, generate_image: 3000, generate_video: 20000 } as const;

function stageIndex(s: DemoVideo['stage']) {
  return ['idea', 'script', 'assets', 'generating', 'editing', 'checking', 'awaiting_review', 'done'].indexOf(s);
}

function qaReport(status: string, durationMs: number, approved: boolean) {
  if (['draft', 'rendering', 'checking', 'failed'].includes(status)) return null;
  const machine = [
    { key: 'readable', label: 'File đọc được', kind: 'machine', status: 'pass', severity: 'blocker', detail: 'Demo' },
    { key: 'duration', label: 'Thời lượng đúng mục tiêu', kind: 'machine', status: 'pass', severity: 'blocker', detail: `${(durationMs / 1000).toFixed(1)} giây (Demo)` },
    { key: 'aspect', label: 'Tỉ lệ 9:16', kind: 'machine', status: 'pass', severity: 'blocker', detail: '1080x1920 (Demo)' },
    { key: 'audio', label: 'Có track âm thanh', kind: 'machine', status: 'pass', severity: 'blocker' },
    { key: 'subtitle_bounds', label: 'Phụ đề trong vùng an toàn', kind: 'machine', status: 'pass', severity: 'warning' },
    { key: 'black_frames', label: 'Không có khung hình trống', kind: 'machine', status: 'pass', severity: 'blocker' },
    { key: 'duplicate', label: 'Không trùng file đã có', kind: 'machine', status: 'pass', severity: 'warning' },
  ];
  const rubric = [
    { key: 'brief_fit', label: 'Đúng brief' },
    { key: 'character_consistency', label: 'Nhất quán nhân vật' },
    { key: 'accuracy', label: 'Chính xác nội dung' },
    { key: 'av_quality', label: 'Chất lượng nghe nhìn' },
  ].map((r) => ({ ...r, kind: 'rubric', severity: 'warning', status: approved ? 'pass' : 'unknown', detail: approved ? 'Người duyệt xác nhận (Demo)' : 'Chưa có người hoặc AI chấm theo rubric' }));
  const checks = [...machine, ...rubric];
  return {
    checks,
    blockers: [],
    warnings: [],
    review_required: !approved,
    passed: checks.filter((c) => c.status === 'pass').length,
    total: checks.length,
    evaluated_at: new Date().toISOString(),
    demo: true,
    note: 'Báo cáo QA mô phỏng (Demo), chưa đo trên file thật',
  };
}

export const seed: SeedFn = async (c, env) => {
  const ws = env.ws;
  await seedLocalConnections(c, ws, true, env.ownerId);
  await c.query(`insert into counters (workspace_id, key, value) values ($1,'video',720) on conflict (workspace_id, key) do update set value = greatest(counters.value, 720)`, [ws]);
  const day = 86_400_000;

  for (const dv of DEMO_VIDEOS) {
    const vid = videoId(dv.n);
    const agentRow = (await c.query(`select id, agent_type from agents where id = $1 and workspace_id = $2`, [AGENTS[dv.agent], ws])).rows[0];
    const agentId: string | null = agentRow?.id ?? null;
    const acvRow = agentId ? (await c.query(`select id, config from agent_config_versions where id = $1`, [AGENT_CONFIG_V1(dv.agent)])).rows[0] : null;
    let styleVersionId: string | null = acvRow?.config?.style_version_id ?? null;
    if (styleVersionId && !(await c.query(`select 1 from style_versions where id = $1 and workspace_id = $2`, [styleVersionId, ws])).rowCount) styleVersionId = null;
    const oppId = dv.opportunity != null && (await c.query(`select 1 from opportunities where id = $1 and workspace_id = $2`, [OPPS[dv.opportunity], ws])).rowCount ? OPPS[dv.opportunity] : null;
    // task do G2 seed (demoId('task', 1..8)); không chèn lại, chỉ tra và gắn agent nếu task chưa có
    const taskId: string | null = oppId ? (await c.query(`select id from tasks where opportunity_id = $1 and workspace_id = $2 order by created_at limit 1`, [oppId, ws])).rows[0]?.id ?? null : null;
    if (taskId && agentId) await c.query(`update tasks set agent_id = $2 where id = $1 and agent_id is null`, [taskId, agentId]);
    const created = new Date(env.now.getTime() - (24 - dv.n) * day * 0.6);
    const updated = new Date(Math.min(env.now.getTime() - 3600_000, created.getTime() + day * 0.4));

    // thumbnail thẻ chữ có nhãn Demo
    const thumbKey = `demo/videos/${dv.n}/thumb.jpg`;
    const card = await renderCardPng({ headline: dv.title, label: videoCode(dv.n), note: 'Ảnh minh hoạ (Demo)', style: { palette: dv.channel.startsWith('remin') ? ['#0F766E', '#FFFFFF', '#042F2E'] : ['#2563EB', '#FFFFFF', '#0F172A'], font: 'Inter', size_px: 60 } });
    await putObject(thumbKey, await toJpegThumb(card));

    const brief = { topic: dv.title, audience: 'Chủ doanh nghiệp SME', cta: 'Theo dõi kênh để xem tiếp', demo: true };
    await c.query(
      `insert into videos (id, workspace_id, code, title, goal, brand_id, channel_id, agent_id, opportunity_id, task_id, style_version_id, stage, exec_state, brief, provenance, thumbnail_url, is_demo, created_by, created_at, updated_at)
       values ($1,$2,$3,$4,$5,(select brand_id from channels where id = $6),$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true,$16,$17,$18)`,
      [vid, ws, videoCode(dv.n), dv.title, 'Tăng nhận biết và thu lead từ chủ doanh nghiệp', CHANNELS[dv.channel], agentId, oppId, taskId, styleVersionId, dv.stage, dv.exec_state, JSON.stringify(brief), JSON.stringify({ source: oppId ? 'opportunity' : 'manual', demo: true }), thumbKey, env.ownerId, created, updated],
    );

    const si = stageIndex(dv.stage);
    if (si < 2) {
      // Ý tưởng hoặc đang viết kịch bản: chưa có cảnh; video đang chạy có run dở
      if (dv.exec_state === 'running') await seedRun(c, env, dv, vid, agentId, acvRow?.id ?? null, { upto: 'script', status: 'running', created });
      continue;
    }

    const lines = SCRIPTS[dv.agent] ?? SCRIPTS.talking_head;
    const k = 3 + (dv.n % 3);
    const scenes = [...lines.slice(0, k - 1), lines[lines.length - 1]].map((d, i) => ({ order: i + 1, dialogue: d, visual_prompt: `Minh hoạ: ${d.slice(0, 60)}`, duration_s: Math.max(2.5, d.split(/\s+/).length / 3) }));
    const scriptId = demoId('script', dv.n * 10 + 1);
    await c.query(
      `insert into script_revisions (id, workspace_id, video_id, revision_number, content, created_by, created_at) values ($1,$2,$3,1,$4,$5,$6)`,
      [scriptId, ws, vid, JSON.stringify({ hook: dv.title, scenes, cta: lines[lines.length - 1], caption: `${dv.title} #doanhnghiep #AI`, source: 'mock', note: 'Kịch bản mẫu (Demo)' }), env.ownerId, created],
    );
    const revIds: string[] = [];
    for (const s of scenes) {
      const sceneId = demoId('scene', dv.n * 10 + s.order);
      const revId = demoId('srev', dv.n * 10 + s.order);
      const failed = dv.n === 7 && s.order === 3;
      const ready = si >= 4 || (si === 3 && s.order < 3);
      const status = failed ? 'failed' : ready ? 'ready' : 'pending';
      await c.query(`insert into scenes (id, workspace_id, video_id, order_index) values ($1,$2,$3,$4)`, [sceneId, ws, vid, s.order]);
      await c.query(
        `insert into scene_revisions (id, workspace_id, scene_id, revision_number, duration_ms, dialogue, prompt, status, audio, error, created_at)
         values ($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10)`,
        [
          revId, ws, sceneId, Math.round(s.duration_s * 1000), s.dialogue, s.visual_prompt, status,
          ready ? JSON.stringify({ key: null, duration_ms: Math.round(s.duration_s * 1000) - 300, placeholder: true, note: 'Giọng mô phỏng (Demo)' }) : null,
          failed ? JSON.stringify({ code: 'provider', message: 'Nhà cung cấp tạo hình trả lỗi (Demo)' }) : ready ? JSON.stringify({ placeholder: true, note: 'Demo: chưa có file media' }) : null,
          created,
        ],
      );
      await c.query(`update scenes set current_revision_id = $2 where id = $1`, [sceneId, revId]);
      revIds.push(revId);
    }
    await c.query(`update videos set current_script_revision_id = $2 where id = $1`, [vid, scriptId]);
    const totalMs = scenes.reduce((s, x) => s + Math.round(x.duration_s * 1000), 0);

    // lần chạy dở hoặc lỗi cho video chưa có phiên bản
    if (!dv.versions.length) {
      if (dv.exec_state === 'running') await seedRun(c, env, dv, vid, agentId, acvRow?.id ?? null, { upto: 'scene', status: 'running', created, sceneCount: k });
      if (dv.exec_state === 'failed') await seedRun(c, env, dv, vid, agentId, acvRow?.id ?? null, { upto: 'scene', status: 'failed', created, sceneCount: k, failScene: 3 });
      continue;
    }

    let currentId: string | null = null;
    for (const [idx, st] of dv.versions.entries()) {
      const vvId = versionId(dv.n, idx);
      const at = new Date(created.getTime() + (idx + 1) * 3600_000 * 5);
      const live = ['rendering', 'checking'].includes(st);
      const runId = await seedRun(c, env, dv, vid, agentId, acvRow?.id ?? null, { upto: live ? (st === 'rendering' ? 'render' : 'qa') : 'review', status: live ? 'running' : 'succeeded', created: at, sceneCount: k, versionId: vvId });
      await c.query(
        `insert into video_versions (id, workspace_id, video_id, version_number, label, status, media_key, checksum, duration_ms, width, height, caption, thumbnail_key, script_revision_id, scene_revision_ids, run_id, resolved_config, qa_report, is_demo, created_by, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,null,null,$7,1080,1920,$8,$9,$10,$11,$12,$13,$14,true,$15,$16,$16)`,
        [
          vvId, ws, vid, idx + 1, idx === 0 ? 'Bản dựng đầu tiên (Demo)' : `Sửa theo góp ý lần ${idx} (Demo)`, st, totalMs,
          `${dv.title} #doanhnghiep #AI`, thumbKey, scriptId, revIds, runId, JSON.stringify(SYSTEM_STYLE_DEFAULTS), JSON.stringify(qaReport(st, totalMs, st === 'approved')), env.ownerId, at,
        ],
      );
      currentId = vvId;
    }
    await c.query(`update videos set current_version_id = $2 where id = $1`, [vid, currentId]);
  }

  // vài nhận xét theo giây ở bản chờ duyệt (Demo)
  const comments: [number, number, number, string, string][] = [
    [10, 0, 2000, USERS.reviewer.id, 'Đoạn mở đầu ổn, giữ nhịp này (Demo).'],
    [10, 0, 9000, USERS.manager.id, 'Cảnh 3 nên rút gọn lời thoại cho dễ nghe (Demo).'],
    [14, 2, 8000, env.ownerId, 'Giọng, nhịp và phụ đề đều ổn. Cho duyệt bản này (Demo).'],
  ];
  for (const [n, idx, tc, author, body] of comments) {
    const exists = (await c.query(`select 1 from users where id = $1`, [author])).rowCount;
    await c.query(`insert into video_comments (workspace_id, video_version_id, timecode_ms, body, author_id, created_at) values ($1,$2,$3,$4,$5,$6)`, [ws, versionId(n, idx), tc, body, exists ? author : env.ownerId, new Date(env.now.getTime() - 3600_000 * (21 - n))]);
  }
};

/** Run mô phỏng: các bước đã xong có output, chi phí giá mô phỏng (is_demo). Trả run id. */
async function seedRun(
  c: ClientBase,
  env: { ws: string; ownerId: string },
  dv: DemoVideo,
  vid: string,
  agentId: string | null,
  acvId: string | null,
  o: { upto: 'script' | 'scene' | 'render' | 'qa' | 'review'; status: 'running' | 'succeeded' | 'failed'; created: Date; sceneCount?: number; versionId?: string; failScene?: number },
): Promise<string> {
  const graph = PRESET_WORKFLOWS[`wf.${dv.agent}`] ?? PRESET_WORKFLOWS['wf.talking_head'];
  const sceneStep = graph.steps.find((s) => s.key === 'scene')!;
  const k = o.sceneCount ?? 4;
  const runStatus = o.status;
  const r = await c.query(
    `insert into runs (workspace_id, agent_id, video_id, agent_config_version_id, kind, config_snapshot, graph_snapshot, status, trigger, error, started_at, finished_at, created_by, is_demo, created_at, updated_at)
     values ($1,$2,$3,$4,'production',$5,$6,$7,'manual',$8,$9,$10,$11,true,$9,$9) returning id`,
    [
      env.ws, agentId, vid, acvId,
      JSON.stringify({ demo: true, agent: agentId ? { id: agentId } : null, style: { style_version_id: null, resolved: SYSTEM_STYLE_DEFAULTS }, brief: { topic: dv.title }, video_id: vid }),
      JSON.stringify(graph), runStatus,
      o.status === 'failed' ? JSON.stringify({ step_key: `scene:${o.failScene}`, error: { message: 'Nhà cung cấp tạo hình trả lỗi (Demo)' } }) : null,
      o.created, o.status === 'running' ? null : new Date(o.created.getTime() + 600_000), env.ownerId,
    ],
  );
  const runId: string = r.rows[0].id;
  const t = (i: number) => new Date(o.created.getTime() + i * 20_000);
  let i = 0;
  const step = async (key: string, status: string, output: unknown, cost: { cap: keyof typeof MOCK_PRICE } | null, attempt = 1, error: unknown = null) => {
    const sr = await c.query(
      `insert into step_runs (workspace_id, run_id, step_key, attempt, status, capability, provider, output, error, cost_minor, currency, started_at, finished_at, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$12) returning id`,
      [env.ws, runId, key, attempt, status, cost?.cap ?? null, cost ? 'mock' : null, output ? JSON.stringify(output) : null, error ? JSON.stringify(error) : null, cost && status === 'succeeded' ? MOCK_PRICE[cost.cap] : null, cost && status === 'succeeded' ? 'VND' : null, t(i), status === 'running' || status === 'pending' ? null : t(i + 1)],
    );
    i++;
    if (cost && status === 'succeeded') {
      await c.query(
        `insert into cost_ledger (workspace_id, entry_type, provider, amount_minor, currency, run_id, step_run_id, agent_id, note, is_demo, created_at)
         values ($1,'actual','mock',$2,'VND',$3,$4,$5,'Chi phí mô phỏng (Demo)',true,$6)`,
        [env.ws, MOCK_PRICE[cost.cap], runId, sr.rows[0].id, agentId, t(i)],
      );
    }
  };
  const order = ['script', 'scene', 'render', 'qa', 'review'];
  const lim = order.indexOf(o.upto);
  const running = o.status === 'running';
  await step('brief', 'succeeded', { video_id: vid, title: dv.title }, null);
  if (lim === 0) {
    await step('script', running ? 'running' : 'succeeded', running ? null : { scene_count: k, source: 'mock' }, running ? null : { cap: 'generate_text' });
    return runId;
  }
  await step('script', 'succeeded', { scene_count: k, source: 'mock', script_revision_id: null }, { cap: 'generate_text' });
  const sceneCap = sceneStep.capability as keyof typeof MOCK_PRICE | null;
  for (let s = 1; s <= k; s++) {
    if (o.failScene === s) {
      for (let a = 1; a <= 3; a++) await step(`scene:${s}`, 'failed', null, null, a, { code: 'provider', message: 'Nhà cung cấp tạo hình trả lỗi (Demo)', retryable: a < 3, will_retry: a < 3 });
      continue;
    }
    if (lim === 1 && running && s === Math.min(3, k)) {
      await step(`scene:${s}`, 'running', null, null);
      continue;
    }
    if (lim === 1 && (running || o.failScene) && s > Math.min(3, k)) {
      await step(`scene:${s}`, 'pending', null, null);
      continue;
    }
    await step(`scene:${s}`, 'succeeded', { reused: false, placeholder: true }, sceneCap ? { cap: sceneCap } : null);
  }
  if (lim === 1) return runId;
  for (let s = 1; s <= k; s++) await step(`voice:${s}`, 'succeeded', { placeholder: true }, { cap: 'tts' });
  await step('render', lim === 2 && running ? 'running' : 'succeeded', lim === 2 && running ? null : { video_version_id: o.versionId, mock: true }, lim === 2 && running ? null : { cap: 'render' });
  if (lim === 2) return runId;
  await step('qa', lim === 3 && running ? 'running' : 'succeeded', lim === 3 && running ? null : { video_version_id: o.versionId, blockers: 0 }, null);
  if (lim === 3) return runId;
  await step('review', 'succeeded', { video_version_id: o.versionId }, null);
  return runId;
}

/** Workspace thật: thêm kết nối dựng video và đọc giọng tại máy (trạng thái theo kiểm tra thật lúc seed). */
export const seedMain: SeedFn = async (c, env) => {
  await seedLocalConnections(c, env.mainWs, false, env.ownerId);
};
