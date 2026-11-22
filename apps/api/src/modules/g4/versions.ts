import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { videoCommentBody } from '@tva/contracts';
import { audit, DomainError, emit, one, q, type Pool } from '@tva/domain';
import { assertChannelScope, requireCtx } from '../../context';
import { ok, parse } from '../../http';
import { mediaUrl, userNames } from './cards';

const idParam = z.object({ id: z.uuid() });

async function loadVersion(pool: Pool, ctx: Awaited<ReturnType<typeof requireCtx>>, id: string) {
  const v = await one<any>(
    pool,
    `select vv.*, v.title as video_title, v.code as video_code, v.channel_id, v.current_version_id, v.is_demo as video_is_demo
       from video_versions vv join videos v on v.id = vv.video_id where vv.id = $1 and vv.workspace_id = $2`,
    [id, ctx.ws],
  );
  if (!v) throw new DomainError('not_found', 'Phiên bản video không tồn tại trong phạm vi của bạn');
  assertChannelScope(ctx, v.channel_id);
  return v;
}

/** Phiên bản video và nhận xét theo giây (dùng ở Hồ sơ video và Phòng duyệt). */
export default async function versionRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  app.get('/video-versions/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const v = await loadVersion(pool, ctx, id);
    const channel = await one<any>(pool, `select id, name, platform, timezone, status from channels where id = $1`, [v.channel_id]);
    const siblings = await q<any>(pool, `select id, version_number, label, status, created_at from video_versions where video_id = $1 order by version_number desc`, [v.video_id]);
    return ok(req, reply, {
      id: v.id, video_id: v.video_id, version_number: v.version_number, label: v.label, status: v.status, is_current: v.current_version_id === v.id, is_demo: v.is_demo,
      media_url: mediaUrl(v.media_key, ctx.ws), poster_url: mediaUrl(v.thumbnail_key, ctx.ws), has_media: !!v.media_key,
      checksum: v.checksum, duration_ms: v.duration_ms, width: v.width, height: v.height, caption: v.caption, thumbnail_key: v.thumbnail_key,
      qa_report: v.qa_report, revision: v.revision, run_id: v.run_id, created_at: v.created_at,
      video: { id: v.video_id, title: v.video_title, code: v.video_code }, channel,
      versions: siblings.map((s) => ({ ...s, is_current: s.id === v.current_version_id })),
    });
  });

  app.get('/video-versions/:id/comments', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const v = await loadVersion(pool, ctx, id);
    const rows = await q<any>(
      pool,
      `select c.id, c.video_version_id, c.timecode_ms, c.body, c.author_id, c.resolved, c.created_at, vv.version_number
         from video_comments c join video_versions vv on vv.id = c.video_version_id
        where c.workspace_id = $1 and vv.video_id = $2 order by c.created_at desc limit 200`,
      [ctx.ws, v.video_id],
    );
    const names = await userNames(pool, rows.map((r) => r.author_id));
    const qs = req.query as { all_versions?: string };
    const list = rows
      .filter((r) => qs.all_versions === '1' || r.video_version_id === id)
      .map((r) => ({ ...r, author_name: names[r.author_id] ?? null, version_label: `v${r.version_number}` }));
    return ok(req, reply, list);
  });

  app.post('/video-versions/:id/comments', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    if (ctx.role === 'viewer') throw new DomainError('forbidden', 'Người xem không được thêm nhận xét');
    const { id } = parse(idParam, req.params);
    const body = parse(videoCommentBody, req.body);
    const v = await loadVersion(pool, ctx, id);
    if (body.timecode_ms != null && v.duration_ms && body.timecode_ms > v.duration_ms + 1000) {
      throw new DomainError('validation_failed', 'Mốc thời gian vượt thời lượng video', { fieldErrors: { timecode_ms: 'Vượt thời lượng' } });
    }
    const c = await one<any>(pool, `insert into video_comments (workspace_id, video_version_id, timecode_ms, body, author_id) values ($1,$2,$3,$4,$5) returning *`, [ctx.ws, id, body.timecode_ms, body.body, ctx.userId]);
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'video_comment.create', entity_type: 'video_version', entity_id: id, after: { timecode_ms: body.timecode_ms }, request_id: req.id });
    await emit(pool, ctx.ws, 'video.comment_added', { video_version_id: id, comment_id: c.id });
    return ok(req, reply, { ...c, author_name: ctx.userName, version_label: `v${v.version_number}` }, {}, 201);
  });
}
