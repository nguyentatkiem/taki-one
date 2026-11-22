import type { VideoCard } from '@tva/contracts';
import { one, q, signedUrl, objectExists, DomainError, type Db } from '@tva/domain';
import { assertChannelScope, scopeSql, type Ctx } from '../../context';
import { deriveExecState } from '../../../../../packages/domain/src/services/groups/g4-video';

/** Cột chung cho thẻ video (kanban và bảng). */
export const CARD_SELECT = `
  v.id, v.code, v.title, v.stage, v.exec_state, v.is_demo, v.updated_at, v.created_at, v.revision, v.thumbnail_url,
  v.channel_id, c.name as channel_name, c.platform, v.agent_id, a.name as agent_name,
  vv.id as version_id, vv.version_number, vv.status as version_status, vv.duration_ms, vv.thumbnail_key,
  coalesce(jsonb_array_length(vv.qa_report->'blockers'), 0)::int as qa_blockers,
  lr.id as run_id, lr.status as run_status, lr.kind as run_kind, coalesce(lr.total_steps, 0)::int as total_steps, coalesce(lr.done_steps, 0)::int as done_steps,
  coalesce(cst.costs, '[]'::jsonb) as costs`;

export const CARD_JOINS = `
  left join channels c on c.id = v.channel_id
  left join agents a on a.id = v.agent_id
  left join video_versions vv on vv.id = v.current_version_id
  left join lateral (
    select r.id, r.status, r.kind,
      (select count(distinct s.step_key) from step_runs s where s.run_id = r.id) as total_steps,
      (select count(*) from (select distinct on (s.step_key) s.status from step_runs s where s.run_id = r.id order by s.step_key, s.attempt desc) x
        where x.status in ('succeeded','skipped')) as done_steps
    from runs r where r.video_id = v.id order by r.created_at desc limit 1) lr on true
  left join lateral (
    select jsonb_agg(jsonb_build_object('currency', t.currency, 'amount_minor', t.amount)) as costs from (
      select l.currency, sum(case when l.entry_type = 'actual' then l.amount_minor when l.entry_type = 'refunded' then -l.amount_minor else 0 end)::bigint as amount
        from cost_ledger l join runs r2 on r2.id = l.run_id where r2.video_id = v.id group by l.currency) t) cst on true`;

export function mediaUrl(key: string | null | undefined, ws: string): string | null {
  if (!key) return null;
  if (!objectExists(key)) return null;
  return signedUrl(key, ws);
}

export function toCard(r: any, ws: string): VideoCard {
  const thumb = r.thumbnail_key ?? r.thumbnail_url ?? null;
  return {
    id: r.id,
    code: r.code,
    title: r.title,
    stage: r.stage,
    exec_state: deriveExecState(r.exec_state, r.run_status),
    is_demo: r.is_demo,
    channel: { id: r.channel_id, name: r.channel_name, platform: r.platform },
    agent: { id: r.agent_id, name: r.agent_name },
    version: { id: r.version_id, number: r.version_number, status: r.version_status, duration_ms: r.duration_ms, qa_blockers: r.qa_blockers ?? 0 },
    run: { id: r.run_id, status: r.run_status, kind: r.run_kind, done: r.done_steps ?? 0, total: r.total_steps ?? 0 },
    cost: (r.costs ?? []).filter((c: any) => c.currency),
    thumbnail_url: mediaUrl(thumb, ws),
    updated_at: r.updated_at,
    revision: r.revision,
  };
}

/**
 * Bộ lọc danh sách video theo truy vấn; luôn giới hạn workspace và phạm vi kênh của người dùng.
 */
export function videoFilters(ctx: Ctx, qs: Record<string, any>, params: unknown[]): string {
  let where = ` v.workspace_id = $1`;
  params.length = 0;
  params.push(ctx.ws);
  if (qs.include_archived !== '1') where += ' and v.archived_at is null';
  const add = (sql: string, val: unknown) => {
    params.push(val);
    where += sql.replace('?', `$${params.length}`);
  };
  if (qs.channel_id) add(' and v.channel_id = ?', qs.channel_id);
  if (qs.brand_id) add(' and v.brand_id = ?', qs.brand_id);
  if (qs.agent_id) add(' and v.agent_id = ?', qs.agent_id);
  if (qs.opportunity_id) add(' and v.opportunity_id = ?', qs.opportunity_id);
  if (qs.task_id) add(' and v.task_id = ?', qs.task_id);
  if (qs.stage) add(' and v.stage = ?', qs.stage);
  if (qs.exec_state) add(' and v.exec_state = ?', qs.exec_state);
  if (qs.q) {
    params.push(`%${String(qs.q).replace(/[%_]/g, (m) => '\\' + m)}%`);
    where += ` and (v.title ilike $${params.length} or v.code ilike $${params.length})`;
  }
  where += scopeSql(ctx, params, 'v.channel_id');
  return where;
}

/** Tải video trong workspace và phạm vi kênh; ngoài phạm vi trả 404. */
export async function loadVideoScoped(db: Db, ctx: Ctx, id: string, opts: { forUpdate?: boolean } = {}) {
  const v = await one<any>(db, `select * from videos where id = $1 and workspace_id = $2${opts.forUpdate ? ' for update' : ''}`, [id, ctx.ws]);
  if (!v) throw new DomainError('not_found', 'Video không tồn tại trong phạm vi của bạn');
  assertChannelScope(ctx, v.channel_id);
  return v;
}

export async function userNames(db: Db, ids: (string | null | undefined)[]): Promise<Record<string, string>> {
  const list = [...new Set(ids.filter(Boolean))] as string[];
  if (!list.length) return {};
  const rows = await q<{ id: string; name: string }>(db, `select id, name from users where id = any($1)`, [list]);
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}
