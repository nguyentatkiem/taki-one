/**
 * Dịch vụ nghiệp vụ nhóm G2: radar đối thủ, video tham chiếu, cơ hội viral (đặc tả mục 06, 07).
 * Dùng chung cho API, worker và seed demo.
 */
import { AdapterError } from '@tva/adapters';
import { normalizeSourceUrl, type Brief } from '@tva/contracts';
import { DomainError } from '../../errors';
import { scoreOpportunity, latestVelocity, type FitInput, type SnapshotPoint, type VideoSeries } from '../../scoring';
import { assertTransition } from '../../state';
import { audit, emit, notify } from '../audit';
import { releaseCost, reserveCost, settleCost } from '../costs';
import { resolveCapability } from '../connections';
import { one, q, type Db } from '../db';
import { createHash } from 'node:crypto';

/* ======================= Đối thủ ======================= */

export type CompetitorInput = {
  url: string;
  platform?: string | null;
  name?: string | null;
  niche?: string | null;
  group_name?: string | null;
  tags?: string[];
  schedule?: string;
};

/** Thêm nguồn theo dõi: chuẩn hoá URL, chống trùng theo platform + external_id hoặc normalized_url. */
export async function addCompetitor(
  db: Db,
  ws: string,
  input: CompetitorInput,
  actor: { user_id: string | null; request_id?: string | null; is_demo?: boolean },
): Promise<{ competitor: any; created: boolean }> {
  const n = normalizeSourceUrl(input.url, input.platform);
  if (!n) throw new DomainError('validation_failed', 'URL hoặc @handle không hợp lệ', { fieldErrors: { url: 'Không đọc được URL' } });
  if (input.platform && input.platform !== n.platform && n.platform !== 'other') {
    throw new DomainError('validation_failed', 'Nền tảng không khớp URL', { fieldErrors: { platform: `URL thuộc ${n.platform}` } });
  }
  const existing = await one<any>(
    db,
    `select * from competitors where workspace_id = $1 and (normalized_url = $2 or (external_id is not null and platform = $3 and external_id = $4)) limit 1`,
    [ws, n.normalized_url, n.platform, n.handle ? n.handle.toLowerCase() : '__none__'],
  );
  if (existing) return { competitor: existing, created: false };
  const row = await one<any>(
    db,
    `insert into competitors (workspace_id, platform, url, normalized_url, handle, name, niche, group_name, tags, schedule, status, source_status, is_demo)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending','unverified',$11)
     on conflict (workspace_id, normalized_url) do nothing returning *`,
    [ws, n.platform, n.url, n.normalized_url, n.handle, input.name ?? n.handle ?? null, input.niche ?? null, input.group_name ?? null, input.tags ?? [], input.schedule ?? 'daily', actor.is_demo ?? false],
  );
  if (!row) {
    // hai request cùng lúc: bản kia đã ghi trước
    const again = await one<any>(db, `select * from competitors where workspace_id = $1 and normalized_url = $2`, [ws, n.normalized_url]);
    return { competitor: again, created: false };
  }
  await audit(db, { workspace_id: ws, actor_id: actor.user_id, action: 'competitor.add', entity_type: 'competitor', entity_id: row.id, after: { url: row.url, platform: row.platform }, request_id: actor.request_id });
  return { competitor: row, created: true };
}

export type CollectResult = {
  ok: boolean;
  code?: string;
  message?: string;
  retryable?: boolean;
  collected: number;
  failed: number;
  unavailable: number;
  mock: boolean;
};

/**
 * Thu thập chỉ số cho video tham chiếu của một đối thủ qua capability fetch_metrics.
 * Không có kết nối đã xác minh → ghi trạng thái chưa kết nối, KHÔNG sinh dữ liệu giả.
 * Snapshot chỉ ghi thêm; lần thu thập lỗi không ghi đè snapshot tốt trước đó.
 */
export async function collectCompetitor(db: Db, ws: string, competitorId: string): Promise<CollectResult> {
  const comp = await one<any>(db, `select * from competitors where id = $1 and workspace_id = $2 and archived_at is null`, [competitorId, ws]);
  if (!comp) return { ok: false, code: 'not_found', message: 'Đối thủ không tồn tại', collected: 0, failed: 0, unavailable: 0, mock: false };
  const wsRow = await one<{ is_demo: boolean }>(db, `select is_demo from workspaces where id = $1`, [ws]);
  let resolved;
  try {
    resolved = await resolveCapability(db, ws, 'fetch_metrics');
  } catch (e) {
    const message = (e as Error).message;
    await q(db, `update competitors set source_status = 'not_connected', last_error = $3, updated_at = now() where id = $1 and workspace_id = $2`, [competitorId, ws, message]);
    await audit(db, { workspace_id: ws, actor_type: 'worker', action: 'competitor.collect_blocked', entity_type: 'competitor', entity_id: competitorId, after: { reason: message } });
    return { ok: false, code: 'capability_missing', message, retryable: true, collected: 0, failed: 0, unavailable: 0, mock: false };
  }
  const { adapter, connection } = resolved;
  const method = connection.is_mock ? 'mock' : 'adapter';
  const refs = await q<any>(db, `select * from reference_videos where workspace_id = $1 and competitor_id = $2 and availability <> 'deleted' order by published_at desc nulls last limit 50`, [ws, competitorId]);
  let collected = 0;
  let failed = 0;
  let unavailable = 0;
  let lastError: string | null = null;
  let authError = false;

  // Kiểm tra nguồn kênh trước (xác thực URL đang ở trạng thái pending)
  try {
    const r = await adapter.invoke('fetch_metrics', { platform: comp.platform, url: comp.url }, { workspace_id: ws, connection, timeout_ms: 30_000 });
    if (r.output?.availability && r.output.availability !== 'available') {
      await q(db, `update competitors set source_status = 'unsupported', last_error = $3, updated_at = now() where id = $1 and workspace_id = $2`, [competitorId, ws, `Nguồn báo trạng thái ${r.output.availability}`]);
    }
  } catch (e) {
    failed++;
    lastError = (e as Error).message;
    if (e instanceof AdapterError && e.kind === 'auth') authError = true;
  }

  if (!failed) {
    for (const ref of refs) {
      try {
        const r = await adapter.invoke('fetch_metrics', { platform: ref.platform, external_id: ref.external_id, url: ref.url }, { workspace_id: ws, connection, timeout_ms: 30_000 });
        const out = r.output ?? {};
        const avail = out.availability ?? 'available';
        if (avail !== 'available') {
          unavailable++;
          await q(db, `update reference_videos set availability = $3, updated_at = now() where id = $1 and workspace_id = $2`, [ref.id, ws, avail]);
          await q(
            db,
            `insert into metric_snapshots (workspace_id, reference_video_id, observed_at, metrics, source, collection_method, completeness, error_code, is_demo)
             values ($1,$2,$3,$4,$5,$6,0,$7,$8)`,
            [ws, ref.id, out.observed_at ?? new Date().toISOString(), JSON.stringify({ views: null, likes: null, comments: null, shares: null }), adapter.id, method, `video_${avail}`, !!wsRow?.is_demo],
          );
          continue;
        }
        const m = out.metrics ?? {};
        const metrics = { views: m.views ?? null, likes: m.likes ?? null, comments: m.comments ?? null, shares: m.shares ?? null };
        await q(
          db,
          `insert into metric_snapshots (workspace_id, reference_video_id, observed_at, published_at, metrics, source, collection_method, completeness, is_demo)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [ws, ref.id, out.observed_at ?? new Date().toISOString(), out.published_at ?? ref.published_at, JSON.stringify(metrics), adapter.id, method, out.completeness ?? completenessOf(metrics), !!wsRow?.is_demo],
        );
        collected++;
      } catch (e) {
        failed++;
        lastError = (e as Error).message;
        if (e instanceof AdapterError && e.kind === 'auth') authError = true;
      }
    }
  }

  const ok = failed === 0;
  if (ok) {
    await q(
      db,
      `update competitors set last_collected_at = now(), source_status = case when source_status = 'unsupported' then source_status else 'ok' end,
              status = case when status = 'pending' or status = 'error' then 'active' else status end, last_error = null, updated_at = now()
        where id = $1 and workspace_id = $2`,
      [competitorId, ws],
    );
  } else {
    // giữ nguyên last_collected_at và snapshot cũ; đánh dấu nguồn lỗi, có thể thử lại
    await q(db, `update competitors set source_status = 'error', status = case when status = 'pending' then 'pending' else 'error' end, last_error = $3, updated_at = now() where id = $1 and workspace_id = $2`, [competitorId, ws, lastError]);
    if (authError) await q(db, `update connections set status = 'reconnect_required', updated_at = now() where id = $1 and workspace_id = $2`, [connection.id, ws]);
    await notify(db, { workspace_id: ws, kind: 'radar_source_error', severity: 'warning', title: `Nguồn đối thủ lỗi: ${comp.name ?? comp.url}`, body: lastError ?? undefined, link: `/radar/competitors/${competitorId}`, entity_type: 'competitor', entity_id: competitorId });
  }
  await audit(db, { workspace_id: ws, actor_type: 'worker', action: 'competitor.collect', entity_type: 'competitor', entity_id: competitorId, after: { collected, failed, unavailable, method } });
  if (collected) await emit(db, ws, 'metrics.ingested', { competitor_id: competitorId, snapshots: collected, method });
  return { ok, code: ok ? undefined : authError ? 'reconnect_required' : 'source_error', message: lastError ?? undefined, retryable: !ok, collected, failed, unavailable, mock: connection.is_mock };
}

function completenessOf(m: Record<string, number | null>): number {
  const vals = Object.values(m);
  return Math.round((vals.filter((v) => v != null).length / vals.length) * 1000) / 1000;
}

/* ======================= Video tham chiếu ======================= */

export function referenceExternalId(platform: string, videoId: string | null, normalizedUrl: string): string {
  return videoId ?? 'url:' + createHash('sha1').update(normalizedUrl).digest('hex').slice(0, 16);
}

export async function addReference(
  db: Db,
  ws: string,
  input: { url: string; platform?: string | null; title?: string | null; competitor_id?: string | null; published_at?: string | null; topic?: string | null; language?: string | null },
  actor: { user_id: string | null; request_id?: string | null; is_demo?: boolean },
): Promise<{ reference: any; created: boolean }> {
  const n = normalizeSourceUrl(input.url, input.platform);
  if (!n) throw new DomainError('validation_failed', 'URL không hợp lệ', { fieldErrors: { url: 'Không đọc được URL' } });
  if (input.competitor_id) {
    const c = await one(db, `select 1 from competitors where id = $1 and workspace_id = $2`, [input.competitor_id, ws]);
    if (!c) throw new DomainError('not_found', 'Đối thủ không tồn tại trong phạm vi');
  }
  const ext = referenceExternalId(n.platform, n.video_external_id, n.normalized_url);
  const existing = await one<any>(db, `select * from reference_videos where workspace_id = $1 and platform = $2 and external_id = $3`, [ws, n.platform, ext]);
  if (existing) return { reference: existing, created: false };
  const row = await one<any>(
    db,
    `insert into reference_videos (workspace_id, competitor_id, platform, external_id, url, title, published_at, topic, language, source, saved, is_demo)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'manual',true,$10)
     on conflict (workspace_id, platform, external_id) do nothing returning *`,
    [ws, input.competitor_id ?? null, n.platform, ext, n.url, input.title ?? null, input.published_at ?? null, input.topic ?? null, input.language ?? null, actor.is_demo ?? false],
  );
  if (!row) return { reference: await one(db, `select * from reference_videos where workspace_id = $1 and platform = $2 and external_id = $3`, [ws, n.platform, ext]), created: false };
  await audit(db, { workspace_id: ws, actor_id: actor.user_id, action: 'reference.add', entity_type: 'reference_video', entity_id: row.id, after: { url: row.url }, request_id: actor.request_id });
  return { reference: row, created: true };
}

const ANALYSIS_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    items: { type: 'array', items: { type: 'object', properties: { start_s: { type: ['number', 'null'] }, end_s: { type: ['number', 'null'] }, label: { type: 'string' }, text: { type: 'string' } }, required: ['text'] } },
  },
  required: ['summary', 'items'],
};

const KIND_PROMPT: Record<string, string> = {
  hook: 'Phân tích hook mở đầu (3 đến 5 giây đầu): câu nói, hình ảnh, lý do giữ người xem.',
  structure: 'Phân tích cấu trúc kể chuyện theo từng đoạn: mở bài, đặt vấn đề, nội dung chính, tổng kết, CTA.',
  pacing: 'Phân tích nhịp dựng: độ dài cảnh, tốc độ cắt, chỗ tăng giảm nhịp.',
  character: 'Phân tích nhân vật: người dẫn, biểu cảm, trang phục, giọng, mức độ tin cậy.',
  topic: 'Phân tích chủ đề: chủ đề chính, góc tiếp cận, nhóm khách hàng phù hợp.',
};

/** Ước tính chi phí phân tích; khi confirm thì tạo bản ghi và job (đặc tả mục 06 "Thao tác phân tích"). */
export async function prepareAnalysis(db: Db, ws: string, referenceId: string, kind: string) {
  const ref = await one<any>(db, `select * from reference_videos where id = $1 and workspace_id = $2`, [referenceId, ws]);
  if (!ref) throw new DomainError('not_found', 'Video tham chiếu không tồn tại trong phạm vi');
  const { adapter, connection } = await resolveCapability(db, ws, 'generate_text');
  const est = adapter.estimate('generate_text', { kind });
  return { ref, adapter, connection, estimate: { amount_minor: est.amount_minor, currency: est.currency, basis: est.basis, provider: adapter.label, is_mock: connection.is_mock } };
}

/** Worker: chạy phân tích một bản ghi reference_analyses (idempotent theo trạng thái). */
export async function runAnalysis(db: Db, analysisId: string) {
  const a = await one<any>(db, `select * from reference_analyses where id = $1`, [analysisId]);
  if (!a || !['queued', 'running'].includes(a.status)) return { skipped: true };
  const ws = a.workspace_id;
  const ref = await one<any>(db, `select * from reference_videos where id = $1 and workspace_id = $2`, [a.reference_video_id, ws]);
  await q(db, `update reference_analyses set status = 'running', updated_at = now() where id = $1`, [analysisId]);
  let reservation: string | null = null;
  try {
    const { adapter, connection } = await resolveCapability(db, ws, 'generate_text');
    const est = adapter.estimate('generate_text', { kind: a.kind });
    reservation = (await reserveCost(db, { workspace_id: ws, amount_minor: est.amount_minor, currency: est.currency, provider: adapter.id, note: `Phân tích ${a.kind} video tham chiếu` })).reservation_id;
    const transcript: { start_s?: number; end_s?: number; text: string }[] = Array.isArray(ref?.transcript) ? ref.transcript : [];
    const prompt = [
      `Video: ${ref?.title ?? ref?.url}`,
      `Nền tảng: ${ref?.platform}. Chủ đề: ${ref?.topic ?? 'chưa rõ'}.`,
      transcript.length ? `Lời thoại có mốc thời gian:\n${transcript.map((t) => `[${t.start_s ?? '?'}-${t.end_s ?? '?'}s] ${t.text}`).join('\n')}` : 'Chưa có lời thoại trích xuất; chỉ suy luận từ tiêu đề, ghi rõ giới hạn.',
      KIND_PROMPT[a.kind] ?? '',
      'Trả JSON gồm summary và items (mỗi item có start_s, end_s nếu trích từ lời thoại, label, text). Tiếng Việt, không bịa số liệu.',
    ].join('\n\n');
    const r = await adapter.invoke('generate_text', { prompt, json_schema: ANALYSIS_SCHEMA, system: 'Bạn là chuyên viên phân tích video ngắn. Phân biệt dữ kiện trích xuất và suy luận.' }, { workspace_id: ws, connection, timeout_ms: 180_000 });
    let content: any = r.output?.json;
    if (!content || typeof content !== 'object') {
      // Adapter mô phỏng: nội dung giữ chỗ có nhãn, trích đúng mốc thời gian từ transcript nếu có
      content = {
        summary: connection.is_mock ? `[Mô phỏng] ${KIND_PROMPT[a.kind] ?? ''} Kết quả mẫu để thử giao diện, không phải phân tích thật.` : String(r.output?.text ?? '').slice(0, 2000),
        items: transcript.slice(0, 4).map((t, i) => ({ start_s: t.start_s ?? null, end_s: t.end_s ?? null, label: `Đoạn ${i + 1}`, text: t.text })),
        mock: connection.is_mock,
      };
    }
    if (reservation) await settleCost(db, reservation, { actual_minor: r.cost?.actual_minor ?? null, request_id: r.provider_request_id ?? null });
    await q(
      db,
      `update reference_analyses set status = 'succeeded', content = $2, performer_type = $3, performed_by = $4, error = null, updated_at = now() where id = $1`,
      [analysisId, JSON.stringify(content), connection.is_mock ? 'mock' : 'ai', r.output?.model ?? adapter.label],
    );
    await audit(db, { workspace_id: ws, actor_type: 'worker', action: 'reference.analysis_done', entity_type: 'reference_analysis', entity_id: analysisId, after: { kind: a.kind, performer: r.output?.model ?? adapter.id } });
    return { ok: true };
  } catch (e) {
    const timeout = e instanceof AdapterError && e.kind === 'timeout';
    if (reservation && !timeout) await releaseCost(db, reservation, 'Phân tích lỗi, không phát sinh chi phí');
    await q(db, `update reference_analyses set status = 'failed', error = $2, updated_at = now() where id = $1`, [analysisId, (e as Error).message]);
    return { ok: false, message: (e as Error).message };
  }
}

/* ======================= Cơ hội ======================= */

export async function seriesFor(db: Db, ws: string, refIds: string[]): Promise<Map<string, VideoSeries & { competitor_id: string | null }>> {
  const out = new Map<string, VideoSeries & { competitor_id: string | null }>();
  if (!refIds.length) return out;
  const refs = await q<any>(db, `select id, published_at, competitor_id from reference_videos where workspace_id = $1 and id = any($2)`, [ws, refIds]);
  for (const r of refs) out.set(r.id, { id: r.id, published_at: r.published_at, snapshots: [], competitor_id: r.competitor_id });
  const snaps = await q<any>(db, `select reference_video_id, observed_at, metrics, source from metric_snapshots where workspace_id = $1 and reference_video_id = any($2) order by observed_at`, [ws, refIds]);
  for (const s of snaps) {
    const v = s.metrics?.views;
    out.get(s.reference_video_id)?.snapshots.push({ observed_at: s.observed_at, views: v == null ? null : Number(v), source: s.source } as SnapshotPoint);
  }
  return out;
}

/** Điểm phù hợp mặc định: so chủ đề với chủ đề trụ cột của thương hiệu; còn lại chờ người dùng đánh giá. */
export async function defaultFit(db: Db, ws: string, opp: { topic: string | null; brand_id: string | null; title: string }): Promise<FitInput> {
  const brand = opp.brand_id ? await one<{ name: string; topics: string[] }>(db, `select name, topics from brands where id = $1 and workspace_id = $2`, [opp.brand_id, ws]) : null;
  const text = `${opp.topic ?? ''} ${opp.title}`.toLowerCase();
  const hit = brand?.topics?.find((t) => text.includes(t.toLowerCase()) || t.toLowerCase().split(/\s+/).some((w) => w.length > 2 && text.includes(w)));
  return {
    audience: { score: 50, reason: 'Mặc định 50, cần người dùng đánh giá mức đúng khách hàng' },
    topic: hit ? { score: 80, reason: `Trùng chủ đề trụ cột "${hit}" của ${brand!.name}` } : { score: 50, reason: brand ? `Chưa khớp chủ đề trụ cột của ${brand.name}` : 'Chưa gắn thương hiệu, mặc định 50' },
    goal: { score: 50, reason: 'Mặc định 50, cần người dùng đánh giá mức đúng mục tiêu kênh' },
  };
}

/** Chấm điểm theo công thức mục 07: B từ snapshot thật, F do người dùng chỉnh, T từ cửa sổ thời điểm. */
export async function scoreOpportunityById(db: Db, ws: string, oppId: string, opts: { fit?: FitInput; now?: Date; actor_id?: string | null; request_id?: string | null } = {}) {
  const opp = await one<any>(db, `select * from opportunities where id = $1 and workspace_id = $2`, [oppId, ws]);
  if (!opp) throw new DomainError('not_found', 'Cơ hội không tồn tại trong phạm vi');
  const mainRef: string | undefined = opp.reference_ids?.[0];
  const fit: FitInput = opts.fit ?? opp.scores?.fit_components ?? (await defaultFit(db, ws, opp));
  let target: VideoSeries = { id: mainRef, published_at: null, snapshots: [] };
  let baseline: VideoSeries[] = [];
  let baselineIds: string[] = [];
  if (mainRef) {
    const s = await seriesFor(db, ws, [mainRef]);
    const t = s.get(mainRef);
    if (t) {
      target = t;
      if (t.competitor_id) {
        baselineIds = (await q<{ id: string }>(db, `select id from reference_videos where workspace_id = $1 and competitor_id = $2 and id <> $3`, [ws, t.competitor_id, mainRef])).map((r) => r.id);
        baseline = [...(await seriesFor(db, ws, baselineIds)).values()];
      }
    }
  }
  const res = scoreOpportunity({ target, baseline, fit, windowEnd: opp.window_end, now: opts.now });
  const scores = {
    ...res,
    evidence: {
      ...res.evidence,
      main_reference_id: mainRef ?? null,
      target_snapshot_count: target.snapshots.length,
      baseline_reference_ids: baselineIds,
      latest_views: [...target.snapshots].reverse().find((x) => x.views != null)?.views ?? null,
    },
  };
  let status = opp.status;
  if (res.priority == null && opp.status === 'new') status = 'evaluating';
  const row = await one<any>(
    db,
    `update opportunities set scores = $3, confidence = $4, algorithm_version = $5, scored_at = $6, status = $7, revision = revision + 1, updated_at = now()
      where id = $1 and workspace_id = $2 returning *`,
    [oppId, ws, JSON.stringify(scores), res.confidence, res.algorithm_version, res.scored_at, status],
  );
  await audit(db, { workspace_id: ws, actor_id: opts.actor_id ?? null, actor_type: opts.actor_id ? 'user' : 'system', action: 'opportunity.score', entity_type: 'opportunity', entity_id: oppId, after: { burst: res.burst, fit: res.fit, timeliness: res.timeliness, priority: res.priority, algorithm_version: res.algorithm_version }, request_id: opts.request_id });
  return row;
}

export type AssignInput = {
  channel_ids: string[];
  agent_id?: string | null;
  variants?: number;
  budget?: { amount_minor: number; currency: string } | null;
  note?: string;
  reason?: string;
};

/**
 * Giao việc: tạo Task có opportunity_id và brief chụp tại thời điểm giao.
 * Gọi trong withIdempotency để một lần nhấn không tạo hai nhiệm vụ.
 * variant = true: biến thể có chủ đích (task mới có variant_of_task_id).
 */
export async function assignOpportunity(
  db: Db,
  ws: string,
  oppId: string,
  input: AssignInput,
  actor: { user_id: string; request_id?: string | null; idempotency_key: string; variant?: boolean },
) {
  const opp = await one<any>(db, `select * from opportunities where id = $1 and workspace_id = $2 for update`, [oppId, ws]);
  if (!opp) throw new DomainError('not_found', 'Cơ hội không tồn tại trong phạm vi');
  let variantOf: string | null = null;
  if (actor.variant) {
    const first = await one<{ id: string }>(db, `select id from tasks where workspace_id = $1 and opportunity_id = $2 and variant_of_task_id is null order by created_at limit 1`, [ws, oppId]);
    if (!first) throw new DomainError('business_rule', 'Cơ hội chưa được giao lần đầu; hãy dùng "Giao nhiệm vụ"');
    variantOf = first.id;
  } else {
    if (opp.status === 'assigned') throw new DomainError('conflict', 'Cơ hội đã được giao. Muốn làm thêm, dùng "Tạo thêm biến thể".');
    assertTransition('opportunity', opp.status, 'assigned');
  }
  const channels = await q<{ id: string; name: string; status: string }>(db, `select id, name, status from channels where workspace_id = $1 and id = any($2) and archived_at is null`, [ws, input.channel_ids]);
  if (channels.length !== new Set(input.channel_ids).size) throw new DomainError('validation_failed', 'Có kênh không tồn tại trong phạm vi', { fieldErrors: { channel_ids: 'Kênh không hợp lệ' } });
  let agent: { id: string; name: string; status: string } | null = null;
  if (input.agent_id) {
    agent = await one(db, `select id, name, status from agents where id = $1 and workspace_id = $2 and archived_at is null`, [input.agent_id, ws]);
    if (!agent) throw new DomainError('validation_failed', 'Agent không tồn tại trong phạm vi', { fieldErrors: { agent_id: 'Agent không hợp lệ' } });
    if (agent.status === 'stopped') throw new DomainError('business_rule', 'Agent đã dừng, không nhận việc mới');
  }
  const refs = opp.reference_ids?.length ? await q<any>(db, `select id, url, title, platform from reference_videos where workspace_id = $1 and id = any($2)`, [ws, opp.reference_ids]) : [];
  const brief: Partial<Brief> = opp.brief ?? {};
  const snapshot = {
    opportunity: { id: opp.id, title: opp.title, topic: opp.topic, brand_id: opp.brand_id },
    brief,
    scores: { burst: opp.scores?.burst ?? null, fit: opp.scores?.fit ?? null, timeliness: opp.scores?.timeliness ?? null, priority: opp.scores?.priority ?? null, confidence: opp.confidence, algorithm_version: opp.algorithm_version, scored_at: opp.scored_at },
    references: refs,
    channels: channels.map((c) => ({ id: c.id, name: c.name })),
    agent: agent ? { id: agent.id, name: agent.name } : null,
    window: { start: opp.window_start, end: opp.window_end },
    assigned_at: new Date().toISOString(),
    assigned_by: actor.user_id,
    note: input.note ?? null,
    variant_reason: actor.variant ? input.reason ?? null : null,
  };
  const task = await one<any>(
    db,
    `insert into tasks (workspace_id, opportunity_id, agent_id, title, brief_snapshot, channel_ids, variants, variant_of_task_id, budget_minor, currency, status, idempotency_key, created_by, is_demo)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft',$11,$12,$13) returning *`,
    [ws, oppId, agent?.id ?? null, (brief.title || opp.title) + (actor.variant ? ' (biến thể)' : ''), JSON.stringify(snapshot), input.channel_ids, input.variants ?? 1, variantOf, input.budget?.amount_minor ?? null, input.budget?.currency ?? null, actor.idempotency_key, actor.user_id, opp.is_demo],
  );
  if (!actor.variant) await q(db, `update opportunities set status = 'assigned', revision = revision + 1, updated_at = now() where id = $1`, [oppId]);
  await audit(db, { workspace_id: ws, actor_id: actor.user_id, action: actor.variant ? 'opportunity.variant' : 'opportunity.assign', entity_type: 'opportunity', entity_id: oppId, after: { task_id: task.id, channel_ids: input.channel_ids, agent_id: agent?.id ?? null, variants: input.variants ?? 1 }, request_id: actor.request_id });
  await emit(db, ws, 'task.created', { task_id: task.id, opportunity_id: oppId, variant_of_task_id: variantOf });
  return { task_id: task.id, opportunity_id: oppId, variant_of_task_id: variantOf, status: task.status, title: task.title };
}

/** Mức tin cậy của một video theo số mốc quan sát hợp lệ (cho màn Khám phá). */
export function observationConfidence(snapshots: SnapshotPoint[]): { level: 'low' | 'medium' | 'high'; velocity: number | null; reason: string } {
  const valid = snapshots.filter((s) => s.views != null);
  const v = latestVelocity(snapshots);
  if (valid.length >= 3 && v.value != null) return { level: 'high', velocity: v.value, reason: `${valid.length} mốc quan sát hợp lệ` };
  if (v.value != null) return { level: 'medium', velocity: v.value, reason: 'Hai mốc quan sát cách nhau ít nhất 30 phút' };
  return { level: 'low', velocity: null, reason: valid.length ? 'Chỉ có một mốc quan sát' : 'Chưa có số liệu quan sát' };
}
