import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, mkdirSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ASSET_TYPES, assetCheckUsage, assetCreate, assetPatch, RIGHTS_STATUSES, SECRET_LIKE } from '@tva/contracts';
import { audit, DomainError, emit, enqueue, one, putFile, q, signedUrl, storagePath, tx, type Pool } from '@tva/domain';
import { requireCtx, requirePermission, type Ctx } from '../../context';
import { keyset, ok, parse } from '../../http';
import { assertRevision } from '../../idempotency';
import {
  ALLOWED_KINDS, assetReferences, checkAssetUsage, extensionMatches, inferAssetType, maxBytesFor, sniffMime,
} from '../../../../../packages/domain/src/services/groups/g6-assets';

/**
 * S23 Kho tài nguyên (đặc tả mục 14): checksum chống trùng, MIME thực, processing → ready/failed,
 * quyền sử dụng, archive thay vì xoá cứng khi đang được dùng, URL tải có thời hạn.
 */
const listQuery = z.object({
  type: z.enum(ASSET_TYPES).optional(),
  category: z.string().trim().max(100).optional(),
  brand_id: z.uuid().optional(),
  tag: z.string().trim().max(50).optional(),
  rights_status: z.enum(RIGHTS_STATUSES).optional(),
  source: z.enum(['upload', 'url', 'demo', 'none']).optional(),
  status: z.enum(['processing', 'ready', 'failed', 'archived']).optional(),
  archived: z.enum(['0', '1']).default('0'),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(24),
  cursor: z.string().optional(),
});

function assetJson(r: any, ws: string) {
  const meta = r.v_meta ?? {};
  const thumbKey = meta.thumbnail_key ?? (r.v_mime?.startsWith('image/') ? r.v_storage_key : null);
  return {
    id: r.id,
    type: r.type,
    name: r.name,
    category: r.category,
    tags: r.tags ?? [],
    brand: r.brand_id ? { id: r.brand_id, name: r.brand_name } : null,
    source_url: r.source_url,
    source_note: r.source_note,
    license_note: r.license_note,
    consent_reference: r.consent_reference,
    permitted_channels: r.permitted_channels ?? [],
    rights_status: r.rights_status,
    expires_at: r.expires_at,
    status: r.status,
    owner: r.owner_user_id ? { id: r.owner_user_id, name: r.owner_name } : null,
    is_demo: r.is_demo,
    revision: r.revision,
    archived_at: r.archived_at,
    created_at: r.created_at,
    updated_at: r.updated_at,
    has_file: !!r.v_storage_key,
    current_version: r.v_id
      ? { id: r.v_id, version_number: r.v_number, mime: r.v_mime, size_bytes: r.v_size, status: r.v_status, duration_ms: meta.duration_ms ?? null, width: meta.width ?? null, height: meta.height ?? null, error: meta.error ?? null }
      : null,
    thumbnail_url: thumbKey ? signedUrl(thumbKey, ws, 1800) : null,
  };
}

const SELECT = `select a.*, b.name as brand_name, u.name as owner_name,
    v.id as v_id, v.version_number as v_number, v.mime as v_mime, v.size_bytes as v_size, v.status as v_status, v.storage_key as v_storage_key, v.meta as v_meta
  from assets a
  left join brands b on b.id = a.brand_id
  left join users u on u.id = a.owner_user_id
  left join lateral (select * from asset_versions x where x.asset_id = a.id order by x.version_number desc limit 1) v on true`;

async function loadAsset(db: Pool, ctx: Ctx, id: string) {
  const r = await one<any>(db, `${SELECT} where a.id = $1 and a.workspace_id = $2`, [id, ctx.ws]);
  if (!r) throw new DomainError('not_found', 'Tài nguyên không tồn tại trong phạm vi của bạn');
  return r;
}

async function assertBrand(db: Pool, ctx: Ctx, brandId?: string | null) {
  if (!brandId) return;
  const b = await one(db, `select 1 from brands where id = $1 and workspace_id = $2`, [brandId, ctx.ws]);
  if (!b) throw new DomainError('validation_failed', 'Thương hiệu không tồn tại', { fieldErrors: { brand_id: 'Không tồn tại' } });
}

const csv = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);

export default async function assetRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  app.get('/assets/summary', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const rows = await q<{ type: string; category: string | null; n: number }>(pool, `select type, category, count(*)::int n from assets where workspace_id = $1 and archived_at is null group by type, category`, [ctx.ws]);
    const rights = await q<{ rights_status: string; n: number }>(pool, `select rights_status, count(*)::int n from assets where workspace_id = $1 and archived_at is null group by 1`, [ctx.ws]);
    const archived = await one<{ n: number }>(pool, `select count(*)::int n from assets where workspace_id = $1 and archived_at is not null`, [ctx.ws]);
    const by_type: Record<string, { total: number; categories: { name: string | null; n: number }[] }> = {};
    for (const t of ASSET_TYPES) by_type[t] = { total: 0, categories: [] };
    for (const r of rows) {
      by_type[r.type] ??= { total: 0, categories: [] };
      by_type[r.type].total += r.n;
      by_type[r.type].categories.push({ name: r.category, n: r.n });
    }
    for (const t of Object.values(by_type)) t.categories.sort((a, b) => b.n - a.n);
    return ok(req, reply, { total: rows.reduce((s, r) => s + r.n, 0), archived: archived!.n, by_type, rights: Object.fromEntries(rights.map((r) => [r.rights_status, r.n])) });
  });

  app.get('/assets', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qy = parse(listQuery, req.query);
    const params: unknown[] = [ctx.ws];
    let where = qy.archived === '1' ? ' and a.archived_at is not null' : ' and a.archived_at is null';
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where += sql.replace('$?', `$${params.length}`);
    };
    if (qy.type) add(' and a.type = $?', qy.type);
    if (qy.category) add(' and a.category = $?', qy.category);
    if (qy.brand_id) add(' and a.brand_id = $?', qy.brand_id);
    if (qy.tag) add(' and $? = any(a.tags)', qy.tag);
    if (qy.rights_status) add(' and a.rights_status = $?', qy.rights_status);
    if (qy.status) add(' and a.status = $?', qy.status);
    if (qy.q) {
      params.push(`%${qy.q}%`);
      where += ` and (a.name ilike $${params.length} or exists (select 1 from unnest(a.tags) t where t ilike $${params.length}))`;
    }
    if (qy.source === 'upload') where += ' and exists (select 1 from asset_versions x where x.asset_id = a.id and x.storage_key is not null)';
    if (qy.source === 'url') where += ' and a.source_url is not null';
    if (qy.source === 'demo') where += ' and a.is_demo';
    if (qy.source === 'none') where += ' and a.source_url is null and not exists (select 1 from asset_versions x where x.asset_id = a.id and x.storage_key is not null)';
    const ks = keyset(qy.cursor, qy.limit, params, 'a');
    const rows = await q<any>(pool, `${SELECT} where a.workspace_id = $1 ${where} ${ks.where} ${ks.limitSql}`, ks.params);
    const { rows: page, next_cursor } = ks.finish(rows);
    const total = await one<{ n: number }>(pool, `select count(*)::int n from assets a where a.workspace_id = $1 ${where}`, params.slice(0, params.length));
    return ok(req, reply, page.map((r) => assetJson(r, ctx.ws)), { next_cursor, total: total!.n });
  });

  app.get('/assets/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const r = await loadAsset(pool, ctx, id);
    const [versions, refs, history] = await Promise.all([
      q(pool, `select id, version_number, mime, size_bytes, checksum, status, meta, created_at, (storage_key is not null) as has_file from asset_versions where asset_id = $1 and workspace_id = $2 order by version_number desc`, [id, ctx.ws]),
      assetReferences(pool, ctx.ws, id),
      q(pool, `select a.id, a.action, a.after, a.created_at, a.actor_type, u.name as actor_name from audit_events a left join users u on u.id = a.actor_id where a.workspace_id = $1 and a.entity_type = 'asset' and a.entity_id = $2 order by a.created_at desc limit 20`, [ctx.ws, id]),
    ]);
    const usage = (await checkAssetUsage(pool, ctx.ws, [id]))[0];
    return ok(req, reply, { ...assetJson(r, ctx.ws), versions, references: refs, history, usage });
  });

  app.get('/assets/:id/download', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const v = await one<{ storage_key: string | null }>(pool, `select x.storage_key from asset_versions x join assets a on a.id = x.asset_id where a.id = $1 and a.workspace_id = $2 order by x.version_number desc limit 1`, [id, ctx.ws]);
    if (!v?.storage_key) throw new DomainError('not_found', 'Tài nguyên không có tệp để tải');
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'asset.download_link', entity_type: 'asset', entity_id: id, request_id: req.id });
    return ok(req, reply, { url: signedUrl(v.storage_key, ctx.ws, 900), expires_in: 900 });
  });

  /** Tạo tài nguyên không có tệp: nhân vật, giọng, tài liệu dạng URL. */
  app.post('/assets', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const b = parse(assetCreate, req.body);
    await assertBrand(pool, ctx, b.brand_id);
    const row = await tx(pool, async (c) => {
      const a = await one<{ id: string }>(
        c,
        `insert into assets (workspace_id, brand_id, type, name, category, tags, source_url, source_note, owner_user_id, license_note, consent_reference, permitted_channels, rights_status, expires_at, status, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'ready',$15) returning id`,
        [ctx.ws, b.brand_id ?? null, b.type, b.name, b.category ?? null, b.tags, b.source_url ?? null, b.source_note ?? null, ctx.userId, b.license_note ?? null, b.consent_reference ?? null, b.permitted_channels, b.rights_status, b.expires_at ?? null, ctx.wsIsDemo],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'asset.create', entity_type: 'asset', entity_id: a!.id, after: b, request_id: req.id });
      return a!;
    });
    return ok(req, reply, assetJson(await loadAsset(pool, ctx, row.id), ctx.ws), {}, 201);
  });

  /** Tải lên: kiểm MIME thực, giới hạn dung lượng theo loại, checksum chống trùng, xử lý bất đồng bộ. */
  app.post('/assets/upload', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    if (!req.isMultipart()) throw new DomainError('bad_request', 'Cần gửi multipart/form-data');
    const part = await req.file();
    if (!part) throw new DomainError('validation_failed', 'Chưa chọn tệp', { fieldErrors: { file: 'Chọn tệp để tải lên' } });
    const f: Record<string, string> = {};
    for (const [k, v] of Object.entries(part.fields ?? {})) {
      const val = Array.isArray(v) ? v[0] : v;
      if (val && (val as any).type === 'field') f[k] = String((val as any).value ?? '');
    }
    const declaredType = f.type && (ASSET_TYPES as readonly string[]).includes(f.type) ? f.type : null;
    const cap = maxBytesFor(declaredType ?? 'video');
    const tmpKey = `tmp/${randomUUID()}`;
    const tmp = storagePath(tmpKey);
    mkdirSync(dirname(tmp), { recursive: true });
    const hash = createHash('sha256');
    let size = 0;
    let head = Buffer.alloc(0);
    try {
      await pipeline(
        part.file,
        new Transform({
          transform(chunk: Buffer, _e, cb) {
            hash.update(chunk);
            size += chunk.length;
            if (head.length < 4096) head = Buffer.concat([head, chunk.subarray(0, 4096 - head.length)]);
            if (size > cap) return cb(new DomainError('validation_failed', `Tệp vượt giới hạn ${Math.round(cap / 1048576)} MB cho loại này`, { fieldErrors: { file: 'Quá dung lượng cho phép' } }));
            cb(null, chunk);
          },
        }),
        createWriteStream(tmp),
      );
    } catch (e) {
      await unlink(tmp).catch(() => {});
      if (e instanceof DomainError) throw e;
      if ((e as any)?.statusCode === 413 || (e as any)?.code === 'FST_REQ_FILE_TOO_LARGE') throw new DomainError('validation_failed', 'Tệp vượt giới hạn dung lượng cấu hình ở server', { fieldErrors: { file: 'Quá dung lượng cho phép' } });
      throw e;
    }
    const cleanup = () => unlink(tmp).catch(() => {});
    if ((part.file as any).truncated) {
      await cleanup();
      throw new DomainError('validation_failed', 'Tệp vượt giới hạn dung lượng cấu hình ở server', { fieldErrors: { file: 'Quá dung lượng cho phép' } });
    }
    if (!size) {
      await cleanup();
      throw new DomainError('validation_failed', 'Tệp rỗng', { fieldErrors: { file: 'Tệp rỗng' } });
    }
    const sniff = sniffMime(head);
    if (!sniff) {
      await cleanup();
      throw new DomainError('validation_failed', 'Không nhận diện được định dạng tệp từ nội dung', { fieldErrors: { file: 'Định dạng không hỗ trợ' } });
    }
    if (!extensionMatches(part.filename ?? '', sniff)) {
      await cleanup();
      throw new DomainError('validation_failed', `Nội dung tệp (${sniff.mime}) không khớp đuôi tên tệp "${part.filename}"`, { fieldErrors: { file: 'Nội dung không khớp định dạng khai báo' } });
    }
    const type = declaredType ?? inferAssetType(sniff);
    if (!(ALLOWED_KINDS[type] ?? []).includes(sniff.kind)) {
      await cleanup();
      throw new DomainError('validation_failed', `Loại tài nguyên "${type}" không nhận tệp ${sniff.mime}`, { fieldErrors: { type: 'Không khớp nội dung tệp' } });
    }
    if (size > maxBytesFor(type)) {
      await cleanup();
      throw new DomainError('validation_failed', `Tệp vượt giới hạn ${Math.round(maxBytesFor(type) / 1048576)} MB cho loại ${type}`, { fieldErrors: { file: 'Quá dung lượng cho phép' } });
    }
    const checksum = hash.digest('hex');
    const dup = await one<{ asset_id: string }>(pool, `select asset_id from asset_versions where workspace_id = $1 and checksum = $2`, [ctx.ws, checksum]);
    if (dup) {
      await cleanup();
      return ok(req, reply, { ...assetJson(await loadAsset(pool, ctx, dup.asset_id), ctx.ws), deduplicated: true }, { deduplicated: true });
    }
    const tags = (csv(f.tags) ?? []).slice(0, 30);
    const name = (f.name?.trim() || part.filename || 'Tài nguyên').slice(0, 200);
    for (const [k, v] of Object.entries({ name, tags: tags.join(' '), license_note: f.license_note ?? '', source_note: f.source_note ?? '' })) {
      if (SECRET_LIKE.test(v)) {
        await cleanup();
        throw new DomainError('validation_failed', 'Thông tin tài nguyên không được chứa mật khẩu hoặc token', { fieldErrors: { [k]: 'Chứa chuỗi giống bí mật' } });
      }
    }
    const brandId = f.brand_id && /^[0-9a-f-]{36}$/i.test(f.brand_id) ? f.brand_id : null;
    await assertBrand(pool, ctx, brandId);
    const rights = (RIGHTS_STATUSES as readonly string[]).includes(f.rights_status ?? '') ? f.rights_status : 'unconfirmed';
    const permitted = (csv(f.permitted_channels) ?? []).filter((p) => ['tiktok', 'facebook', 'youtube', 'instagram'].includes(p));
    const existingAssetId = f.asset_id && /^[0-9a-f-]{36}$/i.test(f.asset_id) ? f.asset_id : null;

    const assetId = existingAssetId ?? randomUUID();
    let versionNumber = 1;
    if (existingAssetId) {
      const ex = await one<{ type: string; archived_at: string | null; n: number }>(pool, `select a.type, a.archived_at, (select coalesce(max(version_number),0) from asset_versions where asset_id = a.id)::int as n from assets a where a.id = $1 and a.workspace_id = $2`, [existingAssetId, ctx.ws]);
      if (!ex) {
        await cleanup();
        throw new DomainError('not_found', 'Tài nguyên không tồn tại');
      }
      if (ex.archived_at) {
        await cleanup();
        throw new DomainError('business_rule', 'Tài nguyên đã lưu trữ, không thêm phiên bản mới');
      }
      if (!(ALLOWED_KINDS[ex.type] ?? []).includes(sniff.kind)) {
        await cleanup();
        throw new DomainError('validation_failed', 'Tệp không cùng loại với tài nguyên hiện có', { fieldErrors: { file: 'Khác loại' } });
      }
      versionNumber = ex.n + 1;
    }
    const storageKey = `ws/${ctx.ws}/assets/${assetId}/v${versionNumber}.${sniff.ext}`;
    await putFile(storageKey, tmp);
    await cleanup();
    let versionId: string;
    try {
      versionId = await tx(pool, async (c) => {
        if (!existingAssetId) {
          await c.query(
            `insert into assets (id, workspace_id, brand_id, type, name, category, tags, source_url, source_note, owner_user_id, license_note, consent_reference, permitted_channels, rights_status, expires_at, status, is_demo)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'processing',$16)`,
            [assetId, ctx.ws, brandId, type, name, f.category?.trim() || null, tags, f.source_url?.trim() || null, f.source_note?.trim() || null, ctx.userId, f.license_note?.trim() || null, f.consent_reference?.trim() || null, permitted, rights, f.expires_at ? new Date(f.expires_at) : null, ctx.wsIsDemo],
          );
        } else {
          await c.query(`update assets set status = 'processing', revision = revision + 1, updated_at = now() where id = $1`, [assetId]);
        }
        const v = await one<{ id: string }>(
          c,
          `insert into asset_versions (workspace_id, asset_id, version_number, storage_key, checksum, mime, size_bytes, meta, status, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,'processing',$9) returning id`,
          [ctx.ws, assetId, versionNumber, storageKey, checksum, sniff.mime, size, JSON.stringify({ original_name: part.filename }), ctx.userId],
        );
        await q(c, `update assets set current_version_id = $2 where id = $1`, [assetId, v!.id]);
        await enqueue(c, { workspace_id: ctx.ws, kind: 'asset.process', payload: { asset_version_id: v!.id }, dedupe_key: `asset.process:${v!.id}` });
        await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: existingAssetId ? 'asset.new_version' : 'asset.upload', entity_type: 'asset', entity_id: assetId, after: { version: versionNumber, mime: sniff.mime, size, checksum }, request_id: req.id });
        await emit(c, ctx.ws, 'asset.uploaded', { asset_id: assetId, version_id: v!.id });
        return v!.id;
      });
    } catch (e) {
      if ((e as any)?.code === '23505') {
        // tải song song cùng tệp: trả bản đã có
        const d = await one<{ asset_id: string }>(pool, `select asset_id from asset_versions where workspace_id = $1 and checksum = $2`, [ctx.ws, checksum]);
        if (d) return ok(req, reply, { ...assetJson(await loadAsset(pool, ctx, d.asset_id), ctx.ws), deduplicated: true }, { deduplicated: true });
      }
      await unlink(storagePath(storageKey)).catch(() => {});
      throw e;
    }
    return ok(req, reply, { ...assetJson(await loadAsset(pool, ctx, assetId), ctx.ws), deduplicated: false, version_id: versionId }, {}, 201);
  });

  app.patch('/assets/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const b = parse(assetPatch, req.body);
    await assertBrand(pool, ctx, b.brand_id);
    await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from assets where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Tài nguyên không tồn tại trong phạm vi của bạn');
      assertRevision(cur, b.expected_revision);
      if (cur.archived_at) throw new DomainError('business_rule', 'Tài nguyên đã lưu trữ; khôi phục trước khi sửa');
      const pick = <K extends string>(k: K, fallback: unknown) => ((b as any)[k] === undefined ? fallback : (b as any)[k]);
      const next = {
        name: pick('name', cur.name), brand_id: pick('brand_id', cur.brand_id), category: pick('category', cur.category), tags: pick('tags', cur.tags),
        source_url: pick('source_url', cur.source_url), source_note: pick('source_note', cur.source_note), license_note: pick('license_note', cur.license_note),
        consent_reference: pick('consent_reference', cur.consent_reference), permitted_channels: pick('permitted_channels', cur.permitted_channels),
        rights_status: pick('rights_status', cur.rights_status), expires_at: pick('expires_at', cur.expires_at),
      };
      await c.query(
        `update assets set name = $3, brand_id = $4, category = $5, tags = $6, source_url = $7, source_note = $8, license_note = $9, consent_reference = $10,
                permitted_channels = $11, rights_status = $12, expires_at = $13, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2`,
        [id, ctx.ws, next.name, next.brand_id, next.category, next.tags, next.source_url, next.source_note, next.license_note, next.consent_reference, next.permitted_channels, next.rights_status, next.expires_at],
      );
      const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(cur[k])));
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: changed.rights_status ? 'asset.rights_change' : 'asset.update', entity_type: 'asset', entity_id: id, before: Object.fromEntries(Object.keys(changed).map((k) => [k, cur[k]])), after: changed, request_id: req.id });
    });
    return ok(req, reply, assetJson(await loadAsset(pool, ctx, id), ctx.ws));
  });

  app.post('/assets/:id/archive', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from assets where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Tài nguyên không tồn tại trong phạm vi của bạn');
      if (cur.archived_at) return;
      await c.query(`update assets set archived_at = now(), status = 'archived', revision = revision + 1, updated_at = now() where id = $1`, [id]);
      await c.query(`update asset_versions set meta = meta || jsonb_build_object('status_before_archive', status), status = 'archived' where asset_id = $1`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'asset.archive', entity_type: 'asset', entity_id: id, before: { status: cur.status }, request_id: req.id });
    });
    return ok(req, reply, assetJson(await loadAsset(pool, ctx, id), ctx.ws));
  });

  app.post('/assets/:id/restore', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from assets where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Tài nguyên không tồn tại trong phạm vi của bạn');
      if (!cur.archived_at) return;
      await c.query(`update asset_versions set status = coalesce(meta->>'status_before_archive', 'ready'), meta = meta - 'status_before_archive' where asset_id = $1`, [id]);
      const v = await one<{ status: string }>(c, `select status from asset_versions where asset_id = $1 order by version_number desc limit 1`, [id]);
      await c.query(`update assets set archived_at = null, status = $2, revision = revision + 1, updated_at = now() where id = $1`, [id, v?.status ?? 'ready']);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'asset.restore', entity_type: 'asset', entity_id: id, request_id: req.id });
    });
    return ok(req, reply, assetJson(await loadAsset(pool, ctx, id), ctx.ws));
  });

  /** Xoá cứng chỉ khi không còn tham chiếu; đang được dùng thì trả 422 và đề nghị lưu trữ. */
  app.delete('/assets/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'versions.release');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const cur = await loadAsset(pool, ctx, id);
    const refs = await assetReferences(pool, ctx.ws, id);
    if (refs.total > 0) {
      throw new DomainError('business_rule', `Tài nguyên đang được ${refs.total} nơi tham chiếu (video, cảnh, phong cách); chỉ có thể lưu trữ để ngăn dùng mới`, { details: { references: refs } });
    }
    const keys = (await q<{ storage_key: string | null; meta: any }>(pool, `select storage_key, meta from asset_versions where asset_id = $1`, [id])).flatMap((v) => [v.storage_key, v.meta?.thumbnail_key]).filter(Boolean) as string[];
    await tx(pool, async (c) => {
      await c.query(`update assets set current_version_id = null where id = $1`, [id]);
      await c.query(`delete from asset_versions where asset_id = $1 and workspace_id = $2`, [id, ctx.ws]);
      await c.query(`delete from assets where id = $1 and workspace_id = $2`, [id, ctx.ws]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'asset.delete', entity_type: 'asset', entity_id: id, before: { name: cur.name, type: cur.type }, request_id: req.id });
    });
    for (const k of keys) await unlink(storagePath(k)).catch(() => {});
    return ok(req, reply, { deleted: true });
  });

  /** Kiểm tra trước khi dùng tài nguyên cho nhiệm vụ (dùng bởi xưởng sản xuất). */
  app.post('/assets/check-usage', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const b = parse(assetCheckUsage, req.body);
    if (b.channel_id && ctx.channelScope != null && !ctx.channelScope.includes(b.channel_id)) throw new DomainError('not_found', 'Kênh không tồn tại trong phạm vi của bạn');
    const r = await checkAssetUsage(pool, ctx.ws, b.asset_ids, b.channel_id);
    return ok(req, reply, { results: r, usable: r.every((x) => x.usable), blocked: r.filter((x) => !x.usable).length });
  });
}
