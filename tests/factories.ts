/**
 * Hàm tạo dữ liệu cho kiểm thử, ghi thẳng SQL vào workspace demo (đã có base seed).
 * Dùng chung cho mọi nhóm để không phụ thuộc seed demo của nhóm khác.
 */
import { randomUUID } from 'node:crypto';
import { agentConfigSchema, type AgentConfig } from '@tva/contracts';
import { hashObject, one, versionHash, type Db } from '@tva/domain';
import { CHANNELS, USERS, WS_DEMO } from '../fixtures/demo/ids';

export const WS = WS_DEMO;

export async function workflowVersionId(db: Db, key = 'wf.talking_head', ws = WS): Promise<string> {
  const r = await one<{ id: string }>(db, `select id from workflow_versions where workspace_id = $1 and workflow_key = $2 order by version_number desc limit 1`, [ws, key]);
  return r!.id;
}

export async function createSkillVersion(db: Db, opts: { name?: string; status?: string; version?: number; skill_id?: string; ws?: string } = {}) {
  const ws = opts.ws ?? WS;
  const skillId = opts.skill_id ?? (await one<{ id: string }>(db, `insert into skills (workspace_id, name, type, owner_user_id) values ($1,$2,'script',$3) returning id`, [ws, opts.name ?? `Skill ${randomUUID().slice(0, 6)}`, USERS.owner.id]))!.id;
  const v = await one<{ id: string }>(
    db,
    `insert into skill_versions (workspace_id, skill_id, version_number, instructions, input_schema, output_schema, status, hash, released_at)
     values ($1,$2,$3,'Viết kịch bản','{"type":"object"}','{"type":"object"}',$4,$5, case when $4 = 'released' then now() end) returning id`,
    [ws, skillId, opts.version ?? 1, opts.status ?? 'released', hashObject({ skillId, v: opts.version ?? 1 })],
  );
  return { skill_id: skillId, version_id: v!.id };
}

export async function createAgent(db: Db, opts: { name?: string; agent_type?: string; status?: string; config?: Partial<AgentConfig>; ws?: string } = {}) {
  const ws = opts.ws ?? WS;
  const type = opts.agent_type ?? 'talking_head';
  const agent = await one<{ id: string }>(db, `insert into agents (workspace_id, name, agent_type, status, escalation_owner, created_by) values ($1,$2,$3,$4,$5,$5) returning id`, [ws, opts.name ?? `Agent ${randomUUID().slice(0, 6)}`, type, opts.status ?? 'active', USERS.owner.id]);
  const cfg = agentConfigSchema.parse({
    name: opts.name ?? 'Agent kiểm thử',
    agent_type: type,
    goal: 'Sản xuất video kiểm thử',
    workflow_version_id: await workflowVersionId(db, `wf.${type}`, ws),
    target_channels: [CHANNELS.taki_tt],
    escalation_owner: USERS.owner.id,
    ...opts.config,
  });
  const acv = await one<{ id: string }>(db, `insert into agent_config_versions (workspace_id, agent_id, version_number, config, hash, created_by) values ($1,$2,1,$3,$4,$5) returning id`, [ws, agent!.id, JSON.stringify(cfg), hashObject(cfg), USERS.owner.id]);
  await db.query(`update agents set current_config_version_id = $2 where id = $1`, [agent!.id, acv!.id]);
  return { agent_id: agent!.id, config_version_id: acv!.id, config: cfg };
}

export async function createTask(db: Db, opts: { agent_id?: string | null; opportunity_id?: string | null; budget_minor?: number | null; channel_ids?: string[]; ws?: string } = {}) {
  const ws = opts.ws ?? WS;
  const t = await one<{ id: string }>(
    db,
    `insert into tasks (workspace_id, opportunity_id, agent_id, title, brief_snapshot, channel_ids, budget_minor, currency, status, created_by)
     values ($1,$2,$3,'Nhiệm vụ kiểm thử','{"topic":"AI cho chủ doanh nghiệp"}',$4,$5,'VND','draft',$6) returning id`,
    [ws, opts.opportunity_id ?? null, opts.agent_id ?? null, opts.channel_ids ?? [CHANNELS.taki_tt], opts.budget_minor ?? null, USERS.owner.id],
  );
  return t!.id;
}

let codeSeq = 9000;
export async function createVideo(db: Db, opts: { title?: string; channel_id?: string; agent_id?: string | null; stage?: string; ws?: string } = {}) {
  const ws = opts.ws ?? WS;
  const v = await one<{ id: string }>(
    db,
    `insert into videos (workspace_id, code, title, channel_id, brand_id, agent_id, stage, created_by)
     values ($1,$2,$3,$4,(select brand_id from channels where id = $4),$5,$6,$7) returning id`,
    [ws, `TEST-VD-${codeSeq++}`, opts.title ?? 'Video kiểm thử', opts.channel_id ?? CHANNELS.taki_tt, opts.agent_id ?? null, opts.stage ?? 'awaiting_review', USERS.owner.id],
  );
  return v!.id;
}

/** Tạo phiên bản video (mặc định đã qua QA, chờ duyệt) và đặt làm bản hiện hành. */
export async function createVersion(db: Db, videoId: string, opts: { status?: string; caption?: string; checksum?: string; current?: boolean; ws?: string } = {}) {
  const ws = opts.ws ?? WS;
  const n = await one<{ n: number }>(db, `select coalesce(max(version_number),0)+1 n from video_versions where video_id = $1`, [videoId]);
  const v = await one<{ id: string; checksum: string; caption: string; thumbnail_key: string | null }>(
    db,
    `insert into video_versions (workspace_id, video_id, version_number, status, media_key, checksum, duration_ms, width, height, caption, qa_report)
     values ($1,$2,$3,$4,$5,$6,45000,1080,1920,$7,'{"blockers":[],"warnings":[],"checks":[]}') returning id, checksum, caption, thumbnail_key`,
    [ws, videoId, n!.n, opts.status ?? 'review_required', `ws/${ws}/test/${videoId}/v${n!.n}.mp4`, opts.checksum ?? randomUUID().replace(/-/g, ''), opts.caption ?? 'Caption kiểm thử'],
  );
  if (opts.current !== false) await db.query(`update videos set current_version_id = $2 where id = $1`, [videoId, v!.id]);
  return { id: v!.id, hash: versionHash(v!) };
}

/** Phê duyệt đã quyết định (approved) cho một phiên bản, hash đúng nội dung hiện tại. */
export async function approveVersion(db: Db, versionId: string, opts: { ws?: string } = {}) {
  const ws = opts.ws ?? WS;
  const v = await one<any>(db, `select * from video_versions where id = $1`, [versionId]);
  await db.query(`update video_versions set status = 'approved' where id = $1`, [versionId]);
  const a = await one<{ id: string }>(
    db,
    `insert into approvals (workspace_id, subject_type, subject_id, subject_version, payload_hash, gate, decided_by, decision, decided_at)
     values ($1,'video_version',$2,$3,$4,'video',$5,'approved',now()) returning id`,
    [ws, versionId, v.revision, versionHash(v), USERS.owner.id],
  );
  return a!.id;
}
