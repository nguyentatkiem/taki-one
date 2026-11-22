import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from '@tva/domain';
import { CHANNELS, USERS, WS_DEMO } from '../../fixtures/demo/ids';
import { OWNER_EMAIL, PASSWORD } from '../helpers';
import { createVersion, createVideo } from '../factories';

/** Đăng nhập lấy cookie (để gửi multipart thủ công). */
export async function loginCookie(app: FastifyInstance, email = OWNER_EMAIL, ws = WS_DEMO): Promise<string> {
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password: PASSWORD } });
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  await app.inject({ method: 'POST', url: '/api/v1/session/workspace', payload: { workspace_id: ws }, headers: { cookie, 'x-tva-client': 'web' } });
  return cookie;
}

export function multipart(fields: Record<string, string>, file: { name: string; content: Buffer; type?: string }) {
  const boundary = '----tva' + randomUUID().replace(/-/g, '');
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type ?? 'application/octet-stream'}\r\n\r\n`));
  parts.push(file.content);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

export async function upload(app: FastifyInstance, cookie: string, fields: Record<string, string>, file: { name: string; content: Buffer; type?: string }) {
  const m = multipart(fields, file);
  const r = await app.inject({ method: 'POST', url: '/api/v1/assets/upload', payload: m.payload, headers: { cookie, 'x-tva-client': 'web', 'content-type': m.contentType } });
  return { status: r.statusCode, body: r.json() };
}

/** PNG 1x1 hợp lệ (có thể thêm byte rác cuối để đổi checksum). */
export function tinyPng(extra = ''): Buffer {
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  return Buffer.concat([Buffer.from(b64, 'base64'), Buffer.from(extra)]);
}

/** Tạo bản đăng đã xuất bản (giờ trước) cho video mới, kèm snapshot tuỳ chọn. */
export async function publishedPublication(db: Db, opts: { hoursAgo: number; channel_id?: string; snapshots?: { h: number; views: number | null; completion_rate?: number | null }[]; title?: string; agent_id?: string | null }) {
  const channel = opts.channel_id ?? CHANNELS.taki_tt;
  const videoId = await createVideo(db, { title: opts.title ?? `Video phân tích ${randomUUID().slice(0, 4)}`, channel_id: channel, stage: 'done', agent_id: opts.agent_id ?? null });
  const v = await createVersion(db, videoId, { status: 'approved' });
  const publishedAt = new Date(Date.now() - opts.hoursAgo * 3_600_000);
  const p = await db.query(
    `insert into publications (workspace_id, video_version_id, channel_id, caption, status, mode, external_post_id, published_at, confirmed_method, created_by)
     values ($1,$2,$3,'cap','published','direct',$4,$5,'platform',$6) returning id`,
    [WS_DEMO, v.id, channel, `ext_${randomUUID().slice(0, 8)}`, publishedAt, USERS.owner.id],
  );
  const pubId: string = p.rows[0].id;
  for (const s of opts.snapshots ?? []) {
    const m: Record<string, number | null> = { views: s.views, likes: null, comments: null, shares: null };
    if (s.completion_rate !== undefined) m.completion_rate = s.completion_rate;
    await db.query(
      `insert into metric_snapshots (workspace_id, publication_id, observed_at, published_at, metrics, source, collection_method, completeness) values ($1,$2,$3,$4,$5,'test','manual',0.25)`,
      [WS_DEMO, pubId, new Date(publishedAt.getTime() + s.h * 3_600_000), publishedAt, JSON.stringify(m)],
    );
  }
  return { publication_id: pubId, video_id: videoId, version_id: v.id, published_at: publishedAt };
}
