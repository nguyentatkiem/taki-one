import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can, EXPERIMENT_MIN_SAMPLE, experimentAction, experimentCreate, experimentPatch, experimentRollback, experimentRollout, type ExperimentCreate } from '@tva/contracts';
import { assertTransition, audit, DomainError, emit, flatten, hashObject, nextCounter, one, q, tx, unflatten, type Db, type Pool } from '@tva/domain';
import { requireCtx, requirePermission, type Ctx } from '../../context';
import { keyset, ok, parse } from '../../http';
import { assertRevision } from '../../idempotency';
import { groupRows, isMature, loadFacts, metricCell, periodRange, toVideoRow, WINDOW_HOURS, type Fact } from './analytics';

/**
 * S22 Học cải tiến (đặc tả mục 13): giả thuyết → thử nghiệm → đánh giá → bản nháp phiên bản mới.
 * - Một video tăng view không tự động cập nhật skill; chấp nhận kết quả chỉ tạo bản nháp, không phát hành.
 * - Thiếu bằng chứng kết luận Inconclusive; thử nghiệm không ngẫu nhiên ghi rõ là quan sát, không khẳng định nhân quả.
 * - Rollout/rollback đổi phiên bản cho lần chạy sau, không sửa output đã xuất bản.
 */
type ExpRow = {
  id: string;
  workspace_id: string;
  title: string;
  observation: string | null;
  sample: any;
  hypothesis: string;
  variable: string;
  primary_metric: string;
  eval_window_hours: number;
  stop_conditions: string | null;
  design: any;
  reviewer_id: string | null;
  status: string;
  budget_minor: number | null;
  currency: string | null;
  conclusion: any;
  target_type: 'skill' | 'style' | null;
  target_id: string | null;
  result_version_id: string | null;
  is_demo: boolean;
  revision: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

async function loadExp(db: Db, ctx: Ctx, id: string, lock = false): Promise<ExpRow> {
  const e = await one<ExpRow>(db, `select * from experiments where id = $1 and workspace_id = $2${lock ? ' for update' : ''}`, [id, ctx.ws]);
  if (!e) throw new DomainError('not_found', 'Thử nghiệm không tồn tại trong phạm vi của bạn');
  return e;
}

async function validateRefs(db: Db, ctx: Ctx, b: Partial<ExperimentCreate>) {
  if (b.reviewer_id) {
    const m = await one(db, `select 1 from memberships where workspace_id = $1 and user_id = $2 and role in ('owner','manager','reviewer')`, [ctx.ws, b.reviewer_id]);
    if (!m) throw new DomainError('validation_failed', 'Người duyệt phải là chủ sở hữu, quản lý hoặc người duyệt của workspace', { fieldErrors: { reviewer_id: 'Không hợp lệ' } });
  }
  if (b.target_id) {
    if (!b.target_type) throw new DomainError('validation_failed', 'Chọn loại đối tượng (skill hoặc phong cách)', { fieldErrors: { target_type: 'Bắt buộc khi có đối tượng' } });
    const t = await one(db, b.target_type === 'skill' ? `select 1 from skills where id = $1 and workspace_id = $2` : `select 1 from styles where id = $1 and workspace_id = $2`, [b.target_id, ctx.ws]);
    if (!t) throw new DomainError('validation_failed', 'Đối tượng thử nghiệm không tồn tại', { fieldErrors: { target_id: 'Không tồn tại' } });
  }
  for (const g of ['control', 'treatment'] as const) {
    const vid = b.design?.[g]?.version_id;
    if (vid) {
      const table = b.target_type === 'style' ? 'style_versions' : 'skill_versions';
      const col = b.target_type === 'style' ? 'style_id' : 'skill_id';
      const v = await one<{ owner: string }>(db, `select ${col} as owner from ${table} where id = $1 and workspace_id = $2`, [vid, ctx.ws]);
      if (!v) throw new DomainError('validation_failed', 'Phiên bản của nhóm không tồn tại', { fieldErrors: { [`design.${g}.version_id`]: 'Không tồn tại' } });
      if (b.target_id && v.owner !== b.target_id) throw new DomainError('validation_failed', 'Phiên bản không thuộc đối tượng thử nghiệm', { fieldErrors: { [`design.${g}.version_id`]: 'Không thuộc đối tượng' } });
    }
  }
}

function canApprove(ctx: Ctx, e: ExpRow) {
  return can(ctx.role, 'versions.release', ctx.grants) || (e.reviewer_id === ctx.userId && can(ctx.role, 'content.review', ctx.grants));
}

async function transition(c: Db, ctx: Ctx, e: ExpRow, to: string, conclusionPatch: Record<string, unknown>, action: string, reqId: string) {
  assertTransition('experiment', e.status, to);
  const conclusion = { ...(e.conclusion ?? {}), ...conclusionPatch };
  const row = await one<ExpRow>(c, `update experiments set status = $3, conclusion = $4, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2 returning *`, [e.id, ctx.ws, to, JSON.stringify(conclusion)]);
  await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: `experiment.${action}`, entity_type: 'experiment', entity_id: e.id, before: { status: e.status }, after: { status: to, ...conclusionPatch }, request_id: reqId });
  return row!;
}

/* ---------------- Đánh giá ---------------- */
type GroupStat = { label: string; n_published: number; n_mature: number; n: number; mean: number | null; sd: number | null; values: number[] };

function stats(values: number[]) {
  if (!values.length) return { mean: null, sd: null };
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const sd = values.length > 1 ? Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1)) : 0;
  return { mean, sd };
}

/** Xấp xỉ p hai phía bằng phân phối chuẩn cho thống kê Welch (ghi rõ là xấp xỉ). */
function welchP(a: number[], b: number[]) {
  const sa = stats(a);
  const sb = stats(b);
  const se = Math.sqrt((sa.sd! ** 2) / a.length + (sb.sd! ** 2) / b.length);
  if (!se) return sa.mean === sb.mean ? 1 : 0;
  const t = Math.abs((sb.mean! - sa.mean!) / se);
  // xấp xỉ erfc
  const x = t / Math.SQRT2;
  const tt = 1 / (1 + 0.3275911 * x);
  const erfc = tt * (0.254829592 + tt * (-0.284496736 + tt * (1.421413741 + tt * (-1.453152027 + tt * 1.061405429)))) * Math.exp(-x * x);
  return Math.min(1, Math.max(0, erfc));
}

async function groupFacts(pool: Pool, ctx: Ctx, e: ExpRow, g: any, since: Date): Promise<Fact[]> {
  const hasScope = g?.version_id || g?.agent_ids?.length || g?.channel_ids?.length;
  if (!hasScope) return [];
  const facts = await loadFacts(pool, ctx, {}, e.eval_window_hours, { from: since, to: new Date() });
  if (!facts.length) return [];
  let videoIds: Set<string> | null = null;
  if (g.version_id) {
    const rows = e.target_type === 'style'
      ? await q<{ id: string }>(pool, `select v.id from videos v where v.workspace_id = $1 and (v.style_version_id = $2 or exists (select 1 from runs r where r.video_id = v.id and r.config_snapshot->'style'->>'style_version_id' = $2::text))`, [ctx.ws, g.version_id])
      : await q<{ id: string }>(pool, `select distinct r.video_id as id from runs r where r.workspace_id = $1 and r.video_id is not null and r.config_snapshot->'skills' @> jsonb_build_array(jsonb_build_object('id', $2::text))`, [ctx.ws, g.version_id]);
    videoIds = new Set(rows.map((r) => r.id));
  }
  return facts.filter((f) => (!videoIds || videoIds.has(f.video_id)) && (!g.agent_ids?.length || (f.agent_id && g.agent_ids.includes(f.agent_id))) && (!g.channel_ids?.length || g.channel_ids.includes(f.channel_id)));
}

async function evaluate(pool: Pool, ctx: Ctx, e: ExpRow) {
  const since = e.conclusion?.started_at ? new Date(e.conclusion.started_at) : new Date(e.created_at);
  const metric = e.primary_metric;
  const wh = e.eval_window_hours;
  const out: Record<'control' | 'treatment', GroupStat> = {} as any;
  for (const g of ['control', 'treatment'] as const) {
    const def = e.design?.[g] ?? {};
    const facts = await groupFacts(pool, ctx, e, def, since);
    const mature = facts.filter((f) => isMature(f, wh));
    let values: number[] = [];
    if (metric === 'first_pass_rate') {
      const vids = [...new Set(facts.map((f) => f.version_id))];
      const fd = vids.length ? await q<{ decision: string }>(pool, `select distinct on (subject_id) decision from approvals where workspace_id = $1 and subject_type = 'video_version' and gate = 'video' and decided_at is not null and subject_id = any($2::uuid[]) order by subject_id, decided_at`, [ctx.ws, vids]) : [];
      values = fd.map((d) => (d.decision === 'approved' || d.decision === 'invalidated' ? 1 : 0));
    } else {
      values = mature.map((f) => metricCell(f, metric, wh).value).filter((v): v is number => v != null);
    }
    out[g] = { label: def.label ?? (g === 'control' ? 'Nhóm kiểm chứng (A)' : 'Nhóm thử (B)'), n_published: facts.length, n_mature: mature.length, n: values.length, ...stats(values), values: values.slice(0, 200) };
  }
  const A = out.control;
  const B = out.treatment;
  const observational = !e.design?.randomized;
  const base = {
    groups: out,
    metric,
    window_hours: wh,
    evaluated_at: new Date().toISOString(),
    observational,
    method: observational ? 'Thử nghiệm quan sát (không ngẫu nhiên): so cohort cùng cửa sổ tuổi; không khẳng định nguyên nhân từ tương quan' : 'So cohort cùng cửa sổ tuổi, phân nhóm ngẫu nhiên',
    min_sample: EXPERIMENT_MIN_SAMPLE,
  };
  if (A.n < EXPERIMENT_MIN_SAMPLE || B.n < EXPERIMENT_MIN_SAMPLE) {
    return {
      status: 'inconclusive',
      conclusion: { ...base, verdict: 'insufficient_sample', reason: `Thiếu mẫu: nhóm A có ${A.n}, nhóm B có ${B.n} video đủ tuổi có dữ liệu (cần ít nhất ${EXPERIMENT_MIN_SAMPLE} mỗi nhóm). Tiếp tục thu thập hoặc tăng cỡ mẫu.` },
    };
  }
  const p = welchP(out.control.values, out.treatment.values);
  const diff = (B.mean ?? 0) - (A.mean ?? 0);
  const rel = A.mean ? diff / A.mean : null;
  const sig = p < 0.05;
  return {
    status: sig ? 'evaluated' : 'inconclusive',
    conclusion: {
      ...base,
      diff_abs: diff,
      diff_rel: rel,
      p_value: Math.round(p * 1000) / 1000,
      p_method: 'Xấp xỉ chuẩn cho thống kê Welch',
      verdict: sig ? (diff > 0 ? 'treatment_better' : 'treatment_worse') : 'not_significant',
      reason: sig
        ? `Chênh lệch có ý nghĩa thống kê (p ≈ ${(Math.round(p * 1000) / 1000).toLocaleString('vi-VN')} < 0,05)${observational ? '; đây là quan sát, cần thận trọng khi suy ra nguyên nhân' : ''}`
        : `Chênh lệch chưa đạt ngưỡng ý nghĩa (p ≈ ${(Math.round(p * 1000) / 1000).toLocaleString('vi-VN')} > 0,05). Chưa đủ bằng chứng.`,
    },
  };
}

/* ---------------- Chấp nhận: tạo bản nháp ---------------- */
function nextLabel(label: string | null | undefined, versionNumber: number) {
  const m = /^(\d+)\.(\d+)$/.exec(label ?? '');
  return m ? `${m[1]}.${Number(m[2]) + 1}` : `${versionNumber}.0`;
}

async function createDraftFromExperiment(c: Db, ctx: Ctx, e: ExpRow) {
  if (!e.target_type || !e.target_id) throw new DomainError('business_rule', 'Thử nghiệm chưa gắn skill hoặc phong cách nên không tạo được bản nháp');
  const note = `Từ thử nghiệm ${e.design?.code ?? ''}: ${e.hypothesis}`.trim();
  const patch = e.design?.treatment?.patch ?? null;
  const fromId = e.design?.treatment?.version_id ?? null;
  if (e.target_type === 'skill') {
    const src = await one<any>(
      c,
      `select * from skill_versions where workspace_id = $1 and skill_id = $2 and ($3::uuid is null or id = $3) order by (status = 'released') desc, version_number desc limit 1`,
      [ctx.ws, e.target_id, fromId],
    );
    if (!src) throw new DomainError('business_rule', 'Skill chưa có phiên bản nào để chép');
    const n = await one<{ n: number }>(c, `select coalesce(max(version_number), 0) + 1 as n from skill_versions where skill_id = $1`, [e.target_id]);
    const fields = {
      instructions: patch?.instructions ?? src.instructions,
      decision_rules: patch?.decision_rules ?? src.decision_rules,
      quality_rubric: patch?.quality_rubric ?? src.quality_rubric,
      test_cases: patch?.test_cases ?? src.test_cases,
    };
    const v = await one<{ id: string; version_number: number }>(
      c,
      `insert into skill_versions (workspace_id, skill_id, version_number, base_version_id, input_schema, output_schema, instructions, decision_rules, required_capabilities, quality_rubric, test_cases, sources, status, change_note, owner_user_id, is_demo)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'draft',$13,$14,$15) returning id, version_number`,
      [ctx.ws, e.target_id, n!.n, src.id, JSON.stringify(src.input_schema), JSON.stringify(src.output_schema), fields.instructions, JSON.stringify(fields.decision_rules), src.required_capabilities, JSON.stringify(fields.quality_rubric), JSON.stringify(fields.test_cases), JSON.stringify([...(src.sources ?? []), { type: 'experiment', id: e.id }]), note, ctx.userId, e.is_demo],
    );
    return { id: v!.id, label: `v${v!.version_number}`, base_version_id: src.id };
  }
  const src = await one<any>(
    c,
    `select * from style_versions where workspace_id = $1 and style_id = $2 and ($3::uuid is null or id = $3) order by (status = 'released') desc, version_number desc limit 1`,
    [ctx.ws, e.target_id, fromId],
  );
  if (!src) throw new DomainError('business_rule', 'Phong cách chưa có phiên bản nào để chép');
  const n = await one<{ n: number; label: string | null }>(c, `select coalesce(max(version_number), 0) + 1 as n, (array_agg(version_label order by version_number desc))[1] as label from style_versions where style_id = $1`, [e.target_id]);
  const flat = { ...flatten(src.config ?? {}), ...(patch && typeof patch === 'object' ? flatten(patch as Record<string, unknown>) : {}) };
  const locked: string[] = src.locked_fields ?? [];
  const lockedChanged = patch ? Object.keys(flatten(patch as Record<string, unknown>)).filter((k) => locked.some((l) => k === l || k.startsWith(l + '.'))) : [];
  const label = nextLabel(n!.label, n!.n);
  const v = await one<{ id: string }>(
    c,
    `insert into style_versions (workspace_id, style_id, version_label, version_number, config, locked_fields, asset_refs, status, change_note, is_demo, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9,$10) returning id`,
    [ctx.ws, e.target_id, label, n!.n, JSON.stringify(unflatten(flat)), locked, src.asset_refs ?? [], note + (lockedChanged.length ? ` (chú ý: đổi trường đã khoá ${lockedChanged.join(', ')})` : ''), e.is_demo, ctx.userId],
  );
  return { id: v!.id, label: `v${label}`, base_version_id: src.id };
}

/* ---------------- Rollout / rollback ---------------- */
async function switchAgentVersion(c: Db, ctx: Ctx, e: ExpRow, agentId: string, toVersionId: string | null, fromConfig: any | null, note: string) {
  const ag = await one<any>(c, `select a.id, a.name, a.current_config_version_id, a.archived_at, acv.config, acv.version_number from agents a left join agent_config_versions acv on acv.id = a.current_config_version_id where a.id = $1 and a.workspace_id = $2 for update of a`, [agentId, ctx.ws]);
  if (!ag) throw new Error('Agent không tồn tại');
  if (ag.archived_at) throw new Error(`Agent ${ag.name} đã lưu trữ`);
  if (!ag.current_config_version_id) throw new Error(`Agent ${ag.name} chưa có phiên bản cấu hình`);
  let config = { ...(ag.config ?? {}) };
  if (fromConfig) config = fromConfig;
  else if (e.target_type === 'skill') {
    const sameSkill = (await q<{ id: string }>(c, `select id from skill_versions where workspace_id = $1 and skill_id = $2`, [ctx.ws, e.target_id])).map((r) => r.id);
    const kept = (config.skill_version_ids ?? []).filter((id: string) => !sameSkill.includes(id));
    config.skill_version_ids = [...kept, toVersionId];
  } else {
    config.style_version_id = toVersionId;
  }
  const n = await one<{ n: number }>(c, `select coalesce(max(version_number), 0) + 1 as n from agent_config_versions where agent_id = $1`, [agentId]);
  const acv = await one<{ id: string }>(c, `insert into agent_config_versions (workspace_id, agent_id, version_number, config, hash, change_note, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [ctx.ws, agentId, n!.n, JSON.stringify(config), hashObject(config), note, ctx.userId]);
  await q(c, `update agents set current_config_version_id = $2, revision = revision + 1, updated_at = now() where id = $1`, [agentId, acv!.id]);
  await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'agent.config_switch', entity_type: 'agent', entity_id: agentId, before: { config_version_id: ag.current_config_version_id }, after: { config_version_id: acv!.id, note, experiment_id: e.id } });
  return { from_config_version_id: ag.current_config_version_id as string, from_config: ag.config, to_config_version_id: acv!.id };
}

/* ---------------- Gợi ý từ dữ liệu ---------------- */
async function proposals(pool: Pool, ctx: Ctx) {
  const range = periodRange('90d');
  const wh = WINDOW_HOURS['24h'];
  const facts = await loadFacts(pool, ctx, {}, wh, range);
  const rows = facts.map((f) => toVideoRow(f, wh, ctx.ws, new Map(), new Map()));
  const out: any[] = [];
  const styles = groupRows(rows, (r) => ({ key: r.style.id, name: r.style.name ?? 'Chưa gắn phong cách' })).filter((g) => g.key && g.with_data >= 3);
  if (styles.length >= 2) {
    const best = styles[0];
    const worst = styles[styles.length - 1];
    if ((best.views_avg ?? 0) > (worst.views_avg ?? 0) * 1.2) {
      out.push({
        id: `style:${best.key}:${worst.key}`,
        kind: 'style',
        label: 'Gợi ý',
        title: `Phong cách "${best.name}" có lượt xem 24 giờ trung bình cao hơn "${worst.name}"`,
        observation: `Trung bình ${best.views_avg} so với ${worst.views_avg} lượt xem sau 24 giờ (mẫu ${best.with_data} và ${worst.with_data} video).`,
        sample: { groups: [{ name: best.name, n: best.with_data, avg: best.views_avg }, { name: worst.name, n: worst.with_data, avg: worst.views_avg }], window: '24h', period: '90d' },
        confidence: best.with_data >= 10 && worst.with_data >= 10 ? 'trung bình' : 'thấp',
        caveat: 'Chỉ là tương quan quan sát; khác biệt có thể do chủ đề, kênh hoặc thời điểm đăng.',
        suggested: { title: `Thử yếu tố của "${best.name}" cho "${worst.name}"`, variable: 'Một yếu tố phong cách (ví dụ kiểu hook)', primary_metric: 'views', target_type: 'style', target_id: worst.key, hypothesis: `Áp một yếu tố của "${best.name}" vào "${worst.name}" sẽ tăng lượt xem 24 giờ` },
      });
    }
  }
  const agents = groupRows(rows, (r) => ({ key: r.agent.id, name: r.agent.name ?? 'Không qua agent' })).filter((g) => g.key);
  const ap = await q<{ agent_id: string; name: string; decided: number; first_ok: number }>(
    pool,
    `with fd as (select distinct on (a.subject_id) a.subject_id, a.decision from approvals a where a.workspace_id = $1 and a.subject_type = 'video_version' and a.gate = 'video' and a.decided_at is not null and a.decided_at > now() - interval '90 days' order by a.subject_id, a.decided_at)
     select ag.id as agent_id, ag.name, count(*)::int as decided, count(*) filter (where fd.decision in ('approved','invalidated'))::int as first_ok
       from fd join video_versions vv on vv.id = fd.subject_id join videos v on v.id = vv.video_id join agents ag on ag.id = v.agent_id
      group by ag.id, ag.name having count(*) >= 3`,
    [ctx.ws],
  );
  for (const a of ap) {
    const rate = a.first_ok / a.decided;
    if (rate < 0.6) {
      out.push({
        id: `agent:${a.agent_id}`,
        kind: 'agent',
        label: 'Gợi ý',
        title: `Agent "${a.name}" có tỷ lệ duyệt lần đầu thấp (${Math.round(rate * 100)}%)`,
        observation: `${a.first_ok}/${a.decided} phiên bản được duyệt ngay lần đầu trong 90 ngày.`,
        sample: { decided: a.decided, first_ok: a.first_ok },
        confidence: a.decided >= 10 ? 'trung bình' : 'thấp',
        caveat: 'Đọc lý do yêu cầu sửa trong Phòng duyệt trước khi đổi skill.',
        suggested: { title: `Cải thiện kịch bản của "${a.name}"`, variable: 'Chỉ dẫn skill kịch bản', primary_metric: 'first_pass_rate', target_type: 'skill', hypothesis: 'Bổ sung quy tắc từ các lý do yêu cầu sửa sẽ tăng tỷ lệ duyệt lần đầu' },
      });
    }
  }
  const channels = groupRows(rows, (r) => ({ key: r.channel?.id ?? null, name: r.channel?.name ?? '' })).filter((g) => g.mature >= 2 && (g.coverage ?? 0) < 0.5);
  for (const ch of channels) {
    out.push({
      id: `coverage:${ch.key}`,
      kind: 'data_quality',
      label: 'Gợi ý',
      title: `Kênh "${ch.name}" thiếu dữ liệu chỉ số`,
      observation: `Chỉ ${ch.with_data}/${ch.mature} video đủ tuổi có số liệu gần mốc 24 giờ.`,
      sample: { mature: ch.mature, with_data: ch.with_data },
      confidence: 'cao',
      caveat: 'Thiếu dữ liệu làm mọi so sánh kém tin cậy.',
      suggested: null,
    });
  }
  void agents;
  return { items: out, basis: { period: '90d', window: '24h', published: rows.length, mature: rows.filter((r) => r.mature).length }, note: rows.length ? undefined : 'Chưa có bản đăng có số liệu để rút gợi ý' };
}

export default async function learningRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  app.get('/experiments', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qy = parse(z.object({ status: z.string().optional(), q: z.string().trim().max(200).optional(), target_id: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().optional() }), req.query);
    const params: unknown[] = [ctx.ws];
    let where = '';
    if (qy.status) {
      params.push(qy.status.split(','));
      where += ` and e.status = any($${params.length}::text[])`;
    }
    if (qy.target_id) {
      params.push(qy.target_id);
      where += ` and e.target_id = $${params.length}`;
    }
    if (qy.q) {
      params.push(`%${qy.q}%`);
      where += ` and (e.title ilike $${params.length} or e.hypothesis ilike $${params.length} or e.design->>'code' ilike $${params.length})`;
    }
    const ks = keyset(qy.cursor, qy.limit, params, 'e', 'updated_at');
    const rows = await q<any>(
      pool,
      `select e.id, e.title, e.hypothesis, e.variable, e.primary_metric, e.status, e.design->>'code' as code, e.target_type, e.target_id, e.result_version_id,
              e.budget_minor, e.currency, e.is_demo, e.created_at, e.updated_at, e.revision,
              e.conclusion->>'started_at' as started_at, e.conclusion->>'verdict' as verdict, e.conclusion->>'reason' as conclusion_reason,
              coalesce(sk.name, st.name) as target_name, u.name as reviewer_name
         from experiments e
         left join skills sk on e.target_type = 'skill' and sk.id = e.target_id
         left join styles st on e.target_type = 'style' and st.id = e.target_id
         left join users u on u.id = e.reviewer_id
        where e.workspace_id = $1 ${where} ${ks.where} ${ks.limitSql}`,
      ks.params,
    );
    const { rows: page, next_cursor } = ks.finish(rows);
    const counts = await q<{ status: string; n: number }>(pool, `select status, count(*)::int n from experiments where workspace_id = $1 group by status`, [ctx.ws]);
    return ok(req, reply, page, { next_cursor, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) });
  });

  /** Lựa chọn cho form: người duyệt, skill, phong cách và phiên bản, agent. */
  app.get('/experiments/options', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const [reviewers, skills, styles, agents] = await Promise.all([
      q(pool, `select u.id, u.name, m.role from memberships m join users u on u.id = m.user_id where m.workspace_id = $1 and m.role in ('owner','manager','reviewer') order by u.name`, [ctx.ws]),
      q(pool, `select s.id, s.name, coalesce(json_agg(json_build_object('id', v.id, 'version_number', v.version_number, 'status', v.status) order by v.version_number) filter (where v.id is not null), '[]') as versions
                 from skills s left join skill_versions v on v.skill_id = s.id and v.archived_at is null where s.workspace_id = $1 and s.archived_at is null group by s.id order by s.name`, [ctx.ws]),
      q(pool, `select s.id, s.name, coalesce(json_agg(json_build_object('id', v.id, 'version_number', v.version_number, 'version_label', v.version_label, 'status', v.status) order by v.version_number) filter (where v.id is not null), '[]') as versions
                 from styles s left join style_versions v on v.style_id = s.id where s.workspace_id = $1 and s.archived_at is null group by s.id order by s.name`, [ctx.ws]),
      q(pool, `select id, name, agent_type, status from agents where workspace_id = $1 and archived_at is null order by name`, [ctx.ws]),
    ]);
    return ok(req, reply, { reviewers, skills, styles, agents });
  });

  app.get('/learning/proposals', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    return ok(req, reply, await proposals(pool, ctx));
  });

  app.post('/experiments', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const b = parse(experimentCreate, req.body);
    await validateRefs(pool, ctx, b);
    const row = await tx(pool, async (c) => {
      const n = await nextCounter(c, ctx.ws, 'experiment');
      const code = `EXP-${String(n).padStart(3, '0')}`;
      const design = { ...b.design, code, note: b.design.note || (b.design.randomized ? '' : 'Thử nghiệm quan sát: nhóm không được phân ngẫu nhiên') };
      const e = await one<ExpRow>(
        c,
        `insert into experiments (workspace_id, title, observation, sample, hypothesis, variable, primary_metric, eval_window_hours, stop_conditions, design, reviewer_id, status, budget_minor, currency, target_type, target_id, created_by, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'proposed',$12,$13,$14,$15,$16,$17) returning *`,
        [ctx.ws, b.title, b.observation, JSON.stringify(b.sample), b.hypothesis, b.variable, b.primary_metric, b.eval_window_hours, b.stop_conditions, JSON.stringify(design), b.reviewer_id, b.budget?.amount_minor ?? null, b.budget?.currency ?? null, b.target_type ?? null, b.target_id ?? null, ctx.userId, ctx.wsIsDemo],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'experiment.create', entity_type: 'experiment', entity_id: e!.id, after: { code, title: b.title }, request_id: req.id });
      await emit(c, ctx.ws, 'experiment.created', { experiment_id: e!.id });
      return e!;
    });
    return ok(req, reply, row, {}, 201);
  });

  app.get('/experiments/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const e = await loadExp(pool, ctx, id);
    let target: any = null;
    if (e.target_type && e.target_id) {
      target = e.target_type === 'skill'
        ? await one(pool, `select s.id, s.name, s.type, (select coalesce(json_agg(json_build_object('id', v.id, 'label', 'v' || v.version_number, 'status', v.status, 'change_note', v.change_note, 'created_at', v.created_at) order by v.version_number), '[]') from skill_versions v where v.skill_id = s.id) as versions from skills s where s.id = $1`, [e.target_id])
        : await one(pool, `select s.id, s.name, s.video_type as type, (select coalesce(json_agg(json_build_object('id', v.id, 'label', 'v' || v.version_label, 'status', v.status, 'change_note', v.change_note, 'created_at', v.created_at) order by v.version_number), '[]') from style_versions v where v.style_id = s.id) as versions from styles s where s.id = $1`, [e.target_id]);
    }
    const [reviewer, spend, history, agentsUsing] = await Promise.all([
      e.reviewer_id ? one(pool, `select id, name from users where id = $1`, [e.reviewer_id]) : null,
      q(pool, `select currency, sum(case entry_type when 'actual' then amount_minor when 'refunded' then -amount_minor else 0 end)::bigint as actual from cost_ledger where workspace_id = $1 and experiment_id = $2 group by currency`, [ctx.ws, id]),
      q(pool, `select a.id, a.action, a.after, a.created_at, a.actor_type, u.name as actor_name from audit_events a left join users u on u.id = a.actor_id where a.workspace_id = $1 and a.entity_type = 'experiment' and a.entity_id = $2 order by a.created_at desc limit 30`, [ctx.ws, id]),
      e.target_type && e.target_id
        ? q(pool, e.target_type === 'skill'
            ? `select a.id, a.name, a.status, (select json_agg(sv.version_number) from skill_versions sv where sv.skill_id = $2 and sv.id::text in (select jsonb_array_elements_text(acv.config->'skill_version_ids'))) as using_versions from agents a join agent_config_versions acv on acv.id = a.current_config_version_id where a.workspace_id = $1 and a.archived_at is null and exists (select 1 from skill_versions sv where sv.skill_id = $2 and sv.id::text in (select jsonb_array_elements_text(acv.config->'skill_version_ids')))`
            : `select a.id, a.name, a.status, (select json_agg(sv.version_label) from style_versions sv where sv.style_id = $2 and sv.id::text = acv.config->>'style_version_id') as using_versions from agents a join agent_config_versions acv on acv.id = a.current_config_version_id where a.workspace_id = $1 and a.archived_at is null and exists (select 1 from style_versions sv where sv.style_id = $2 and sv.id::text = acv.config->>'style_version_id')`, [ctx.ws, e.target_id])
        : [],
    ]);
    return ok(req, reply, { ...e, code: e.design?.code ?? null, target, reviewer, spend, history, agents_using_target: agentsUsing, can_approve: canApprove(ctx, e) });
  });

  app.patch('/experiments/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const b = parse(experimentPatch, req.body);
    const row = await tx(pool, async (c) => {
      const e = await loadExp(c, ctx, id, true);
      assertRevision(e, b.expected_revision);
      if (!['proposed', 'approved'].includes(e.status)) throw new DomainError('business_rule', 'Chỉ sửa được thử nghiệm ở trạng thái Đề xuất hoặc Đã duyệt');
      await validateRefs(c, ctx, { ...b, target_type: b.target_type ?? e.target_type, target_id: b.target_id ?? e.target_id });
      const design = b.design ? { ...b.design, code: e.design?.code } : e.design;
      // Sửa nội dung sau khi đã duyệt thì phải duyệt lại
      const status = e.status === 'approved' ? 'proposed' : e.status;
      const r = await one<ExpRow>(
        c,
        `update experiments set title = $3, observation = $4, sample = $5, hypothesis = $6, variable = $7, primary_metric = $8, eval_window_hours = $9, stop_conditions = $10,
                design = $11, reviewer_id = $12, budget_minor = $13, currency = $14, target_type = $15, target_id = $16, status = $17, revision = revision + 1, updated_at = now()
          where id = $1 and workspace_id = $2 returning *`,
        [id, ctx.ws, b.title ?? e.title, b.observation ?? e.observation, JSON.stringify(b.sample ?? e.sample), b.hypothesis ?? e.hypothesis, b.variable ?? e.variable, b.primary_metric ?? e.primary_metric,
          b.eval_window_hours ?? e.eval_window_hours, b.stop_conditions ?? e.stop_conditions, JSON.stringify(design), b.reviewer_id ?? e.reviewer_id,
          b.budget === undefined ? e.budget_minor : b.budget?.amount_minor ?? null, b.budget === undefined ? e.currency : b.budget?.currency ?? null,
          b.target_type === undefined ? e.target_type : b.target_type, b.target_id === undefined ? e.target_id : b.target_id, status],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'experiment.update', entity_type: 'experiment', entity_id: id, before: { revision: e.revision, status: e.status }, after: { revision: r!.revision, status, reapproval_required: e.status === 'approved' }, request_id: req.id });
      return r!;
    });
    return ok(req, reply, row);
  });

  app.post('/experiments/:id/approve', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const row = await tx(pool, async (c) => {
      const e = await loadExp(c, ctx, id, true);
      if (!canApprove(ctx, e)) throw new DomainError('forbidden', 'Chỉ người duyệt được giao, quản lý hoặc chủ sở hữu mới duyệt được thử nghiệm');
      return transition(c, ctx, e, 'approved', { approved_at: new Date().toISOString(), approved_by: ctx.userId }, 'approve', req.id);
    });
    return ok(req, reply, row);
  });

  app.post('/experiments/:id/reject', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const b = parse(experimentAction.extend({ reason: z.string().trim().min(3, 'Nhập lý do (ít nhất 3 ký tự)') }), req.body);
    const row = await tx(pool, async (c) => {
      const e = await loadExp(c, ctx, id, true);
      if (!canApprove(ctx, e)) throw new DomainError('forbidden', 'Chỉ người duyệt được giao, quản lý hoặc chủ sở hữu mới bác bỏ được thử nghiệm');
      return transition(c, ctx, e, 'rejected', { rejected_at: new Date().toISOString(), rejected_by: ctx.userId, reason: b.reason }, 'reject', req.id);
    });
    return ok(req, reply, row);
  });

  app.post('/experiments/:id/start', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const row = await tx(pool, async (c) => {
      const e = await loadExp(c, ctx, id, true);
      if (e.budget_minor != null && e.currency) {
        // chi phí thử nằm trong ngân sách riêng của thử nghiệm
        await c.query(
          `insert into budgets (workspace_id, scope_type, scope_id, period, limit_minor, currency, updated_by) values ($1,'experiment',$2,'total',$3,$4,$5)
           on conflict (workspace_id, scope_type, scope_id, period, currency) do update set limit_minor = excluded.limit_minor, updated_at = now(), revision = budgets.revision + 1`,
          [ctx.ws, id, e.budget_minor, e.currency, ctx.userId],
        );
      }
      return transition(c, ctx, e, 'running', { started_at: new Date().toISOString(), started_by: ctx.userId }, 'start', req.id);
    });
    return ok(req, reply, row);
  });

  app.post('/experiments/:id/stop', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const b = parse(experimentAction.extend({ reason: z.string().trim().min(3, 'Nêu lý do dừng (ví dụ vượt chi phí, lỗi chất lượng)') }), req.body);
    const row = await tx(pool, async (c) => {
      const e = await loadExp(c, ctx, id, true);
      return transition(c, ctx, e, 'inconclusive', { stopped_at: new Date().toISOString(), stopped_by: ctx.userId, verdict: 'stopped', reason: `Dừng sớm: ${b.reason}` }, 'stop', req.id);
    });
    return ok(req, reply, row);
  });

  app.post('/experiments/:id/evaluate', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const e0 = await loadExp(pool, ctx, id);
    if (e0.status !== 'running') throw new DomainError('invalid_transition', 'Chỉ đánh giá được thử nghiệm đang chạy');
    const ev = await evaluate(pool, ctx, e0);
    const row = await tx(pool, async (c) => {
      const e = await loadExp(c, ctx, id, true);
      if (e.revision !== e0.revision) throw new DomainError('revision_conflict', 'Thử nghiệm vừa thay đổi, hãy đánh giá lại');
      const r = await transition(c, ctx, e, ev.status, ev.conclusion, 'evaluate', req.id);
      await emit(c, ctx.ws, 'experiment.evaluated', { experiment_id: id, status: ev.status });
      return r;
    });
    return ok(req, reply, row);
  });

  /** Chấp nhận kết quả: tạo bản nháp skill/style, không phát hành, không đổi agent. */
  app.post('/experiments/:id/adopt', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const out = await tx(pool, async (c) => {
      const e = await loadExp(c, ctx, id, true);
      if (e.status !== 'evaluated') throw new DomainError('invalid_transition', e.status === 'inconclusive' ? 'Thử nghiệm chưa kết luận (thiếu bằng chứng), không áp dụng được' : 'Chỉ áp dụng được thử nghiệm đã đánh giá');
      if (!canApprove(ctx, e)) throw new DomainError('forbidden', 'Chỉ người duyệt được giao, quản lý hoặc chủ sở hữu mới chấp nhận kết quả');
      const draft = await createDraftFromExperiment(c, ctx, e);
      await q(c, `update experiments set result_version_id = $3 where id = $1 and workspace_id = $2`, [id, ctx.ws, draft.id]);
      const row = await transition(c, ctx, { ...e }, 'adopted', { adopted_at: new Date().toISOString(), adopted_by: ctx.userId, draft_version: draft, next_step: 'Chạy kiểm thử hồi quy và phát hành bản nháp ở thư viện trước khi rollout' }, 'adopt', req.id);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: `${e.target_type}_version.create_draft`, entity_type: `${e.target_type}_version`, entity_id: draft.id, after: { from_experiment: id, base_version_id: draft.base_version_id }, request_id: req.id });
      await emit(c, ctx.ws, 'experiment.adopted', { experiment_id: id, draft_version_id: draft.id });
      return { experiment: { ...row, result_version_id: draft.id }, draft_version_id: draft.id, target_type: e.target_type };
    });
    return ok(req, reply, out);
  });

  /** Rollout phiên bản đã phát hành cho nhóm agent (lần chạy sau), có log từng agent. */
  app.post('/experiments/:id/rollout', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'versions.release');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const b = parse(experimentRollout, req.body);
    const e = await loadExp(pool, ctx, id);
    if (!['adopted', 'evaluated'].includes(e.status)) throw new DomainError('business_rule', 'Chỉ rollout sau khi thử nghiệm đã đánh giá và được chấp nhận');
    if (!e.target_type || !e.target_id) throw new DomainError('business_rule', 'Thử nghiệm chưa gắn skill hoặc phong cách');
    const v = await one<{ status: string; owner: string }>(pool, e.target_type === 'skill' ? `select status, skill_id as owner from skill_versions where id = $1 and workspace_id = $2` : `select status, style_id as owner from style_versions where id = $1 and workspace_id = $2`, [b.version_id, ctx.ws]);
    if (!v || v.owner !== e.target_id) throw new DomainError('validation_failed', 'Phiên bản không thuộc đối tượng thử nghiệm', { fieldErrors: { version_id: 'Không hợp lệ' } });
    if (v.status !== 'released') throw new DomainError('business_rule', 'Phiên bản chưa phát hành: chạy kiểm thử hồi quy và phát hành ở thư viện trước khi rollout');
    const results: { agent_id: string; ok: boolean; message?: string; to_config_version_id?: string }[] = [];
    const rollouts: any[] = [];
    for (const agentId of b.agent_ids) {
      try {
        const r = await tx(pool, (c) => switchAgentVersion(c, ctx, e, agentId, b.version_id, null, `Rollout ${e.target_type} từ ${e.design?.code ?? 'thử nghiệm'}`));
        results.push({ agent_id: agentId, ok: true, to_config_version_id: r.to_config_version_id });
        rollouts.push({ agent_id: agentId, version_id: b.version_id, from_config_version_id: r.from_config_version_id, to_config_version_id: r.to_config_version_id, at: new Date().toISOString(), by: ctx.userId });
      } catch (err) {
        results.push({ agent_id: agentId, ok: false, message: (err as Error).message });
      }
    }
    await tx(pool, async (c) => {
      const cur = await loadExp(c, ctx, id, true);
      const conclusion = { ...(cur.conclusion ?? {}), rollouts: [...(cur.conclusion?.rollouts ?? []), ...rollouts] };
      await q(c, `update experiments set conclusion = $3, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2`, [id, ctx.ws, JSON.stringify(conclusion)]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'experiment.rollout', entity_type: 'experiment', entity_id: id, after: { version_id: b.version_id, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length }, request_id: req.id });
    });
    return ok(req, reply, { succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results });
  });

  /** Rollback: trả agent về cấu hình trước rollout cho lần chạy sau; không sửa output đã xuất bản. */
  app.post('/experiments/:id/rollback', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'versions.release');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const b = parse(experimentRollback, req.body);
    const e = await loadExp(pool, ctx, id);
    const pending = (e.conclusion?.rollouts ?? []).filter((r: any) => !r.rolled_back_at && (!b.agent_ids?.length || b.agent_ids.includes(r.agent_id)));
    if (!pending.length) throw new DomainError('business_rule', 'Không có rollout nào để hoàn tác');
    const results: { agent_id: string; ok: boolean; message?: string }[] = [];
    const done = new Map<string, string>();
    for (const r of pending) {
      try {
        const prev = await one<{ config: any }>(pool, `select config from agent_config_versions where id = $1 and workspace_id = $2`, [r.from_config_version_id, ctx.ws]);
        if (!prev) throw new Error('Không thấy cấu hình trước rollout');
        const s = await tx(pool, (c) => switchAgentVersion(c, ctx, e, r.agent_id, null, prev.config, `Rollback từ ${e.design?.code ?? 'thử nghiệm'} về cấu hình trước rollout`));
        done.set(r.to_config_version_id, s.to_config_version_id);
        results.push({ agent_id: r.agent_id, ok: true });
      } catch (err) {
        results.push({ agent_id: r.agent_id, ok: false, message: (err as Error).message });
      }
    }
    await tx(pool, async (c) => {
      const cur = await loadExp(c, ctx, id, true);
      const rollouts = (cur.conclusion?.rollouts ?? []).map((r: any) => (done.has(r.to_config_version_id) ? { ...r, rolled_back_at: new Date().toISOString(), rolled_back_by: ctx.userId, rollback_config_version_id: done.get(r.to_config_version_id) } : r));
      await q(c, `update experiments set conclusion = $3, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2`, [id, ctx.ws, JSON.stringify({ ...(cur.conclusion ?? {}), rollouts })]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'experiment.rollback', entity_type: 'experiment', entity_id: id, after: { succeeded: done.size, failed: results.length - done.size }, request_id: req.id });
    });
    return ok(req, reply, { succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results });
  });
}
