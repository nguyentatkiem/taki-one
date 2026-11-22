import { DomainError, one, q, type Db } from '@tva/domain';
import type { Ctx } from '../../context';

/**
 * Tập kênh hiệu lực cho một truy vấn: giao của bộ lọc (thương hiệu, kênh) và channel_scope của thành viên.
 * ids = null nghĩa là không giới hạn (gồm cả bản ghi không gắn kênh).
 */
export type ChannelSet = { ids: string[] | null; includeNull: boolean };

export async function resolveChannelSet(db: Db, ctx: Ctx, f: { brand_id?: string | null; channel_id?: string | null }): Promise<ChannelSet> {
  const brand = f.brand_id || null;
  const channel = f.channel_id || null;
  if (!brand && !channel) {
    if (ctx.channelScope == null) return { ids: null, includeNull: true };
    return { ids: ctx.channelScope, includeNull: true };
  }
  const params: unknown[] = [ctx.ws];
  let where = 'workspace_id = $1';
  if (brand) {
    params.push(brand);
    where += ` and brand_id = $${params.length}`;
  }
  if (channel) {
    params.push(channel);
    where += ` and id = $${params.length}`;
  }
  if (ctx.channelScope != null) {
    params.push(ctx.channelScope);
    where += ` and id = any($${params.length}::uuid[])`;
  }
  const rows = await q<{ id: string }>(db, `select id from channels where ${where}`, params);
  return { ids: rows.map((r) => r.id), includeNull: false };
}

/** Mệnh đề lọc cột channel theo ChannelSet; push tham số. */
export function channelClause(set: ChannelSet, params: unknown[], col: string): string {
  if (set.ids == null) return '';
  params.push(set.ids);
  return ` and (${col} = any($${params.length}::uuid[])${set.includeNull ? ` or ${col} is null` : ''})`;
}

/** Tìm kênh trong workspace và phạm vi; ngoài phạm vi trả 404 (không lộ sự tồn tại). */
export async function getChannelInScope<T = any>(db: Db, ctx: Ctx, id: string): Promise<T> {
  const row = await one<any>(db, `select * from channels where id = $1 and workspace_id = $2`, [id, ctx.ws]);
  if (!row || (ctx.channelScope != null && !ctx.channelScope.includes(row.id))) {
    throw new DomainError('not_found', 'Kênh không tồn tại trong phạm vi của bạn');
  }
  return row as T;
}

export async function getBrand<T = any>(db: Db, ctx: Ctx, id: string): Promise<T> {
  const row = await one<any>(db, `select * from brands where id = $1 and workspace_id = $2`, [id, ctx.ws]);
  if (!row) throw new DomainError('not_found', 'Thương hiệu không tồn tại trong phạm vi của bạn');
  if (ctx.channelScope != null) {
    // thành viên giới hạn kênh chỉ thấy thương hiệu có kênh trong phạm vi
    const vis = await one(db, `select 1 from channels where workspace_id = $1 and brand_id = $2 and id = any($3::uuid[])`, [ctx.ws, id, ctx.channelScope]);
    if (!vis) throw new DomainError('not_found', 'Thương hiệu không tồn tại trong phạm vi của bạn');
  }
  return row as T;
}

export const PERIOD_MS: Record<string, number> = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000, '90d': 90 * 86_400_000 };

/** Chỉ owner hoặc manager. */
export function requireManagerial(ctx: Ctx) {
  if (ctx.role !== 'owner' && ctx.role !== 'manager') throw new DomainError('forbidden', 'Chỉ chủ sở hữu hoặc quản lý được thực hiện thao tác này');
}
