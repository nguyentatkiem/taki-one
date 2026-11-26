import { agentConfigSchema, type AgentConfig } from '@tva/contracts';
import { DomainError, flatten, one, q, resolveLayers, SYSTEM_STYLE_DEFAULTS, type Db, type Layer } from '@tva/domain';
import { PRESET_WORKFLOWS } from './presets';
import type { RunConfigSnapshot, WorkflowGraph } from './types';

/**
 * Chụp cấu hình cho một lần chạy (đặc tả mục 09, 10, 18): agent config version, skill versions,
 * style đã resolve theo thứ tự hệ thống → thương hiệu → kênh → phong cách → agent → nhiệm vụ,
 * và đồ thị workflow. Kết quả lưu vào run để truy nguyên và tái tạo.
 */
export async function loadLayersFor(db: Db, ws: string, ids: { brand_id?: string | null; channel_id?: string | null; agent_id?: string | null; task_id?: string | null; style_version_id?: string | null }): Promise<Layer[]> {
  const layers: Layer[] = [{ scope: 'system', label: 'Mặc định hệ thống', values: SYSTEM_STYLE_DEFAULTS }];
  const get = async (scope: string, id: string | null | undefined, label: string) => {
    if (!id) return;
    const r = await one<{ values: Record<string, unknown>; locked_fields: string[] }>(db, `select values, locked_fields from config_layers where workspace_id = $1 and scope_type = $2 and scope_id = $3`, [ws, scope, id]);
    if (r) layers.push({ scope, label, values: r.values ?? {}, locked_fields: r.locked_fields ?? [] });
  };
  if (ids.brand_id) {
    const b = await one<{ name: string }>(db, `select name from brands where id = $1 and workspace_id = $2`, [ids.brand_id, ws]);
    await get('brand', ids.brand_id, `Thương hiệu ${b?.name ?? ''}`.trim());
  }
  if (ids.channel_id) {
    const c = await one<{ name: string }>(db, `select name from channels where id = $1 and workspace_id = $2`, [ids.channel_id, ws]);
    await get('channel', ids.channel_id, `Kênh ${c?.name ?? ''}`.trim());
  }
  if (ids.style_version_id) {
    const sv = await one<{ config: Record<string, unknown>; locked_fields: string[]; version_label: string; name: string }>(
      db,
      `select sv.config, sv.locked_fields, sv.version_label, s.name from style_versions sv join styles s on s.id = sv.style_id where sv.id = $1 and sv.workspace_id = $2`,
      [ids.style_version_id, ws],
    );
    if (!sv) throw new DomainError('not_found', 'Phiên bản phong cách không tồn tại');
    layers.push({ scope: 'style', label: `Phong cách ${sv.name} v${sv.version_label}`, values: flatten(sv.config ?? {}), locked_fields: sv.locked_fields ?? [] });
  }
  await get('agent', ids.agent_id, 'Agent');
  await get('task', ids.task_id, 'Nhiệm vụ');
  return layers;
}

export async function loadWorkflow(db: Db, ws: string, cfg: Pick<AgentConfig, 'workflow_version_id'>, agentType: string): Promise<{ graph: WorkflowGraph; workflow_version_id: string | null }> {
  if (cfg.workflow_version_id) {
    const wf = await one<{ id: string; graph: WorkflowGraph }>(db, `select id, graph from workflow_versions where id = $1 and workspace_id = $2`, [cfg.workflow_version_id, ws]);
    if (!wf) throw new DomainError('not_found', 'Phiên bản workflow không tồn tại');
    return { graph: wf.graph, workflow_version_id: wf.id };
  }
  const t = await one<{ default_workflow_key: string }>(db, `select default_workflow_key from agent_types where key = $1 and (workspace_id = $2 or workspace_id is null) order by workspace_id nulls last limit 1`, [agentType, ws]);
  const key = t?.default_workflow_key ?? `wf.${agentType}`;
  const wf = await one<{ id: string; graph: WorkflowGraph }>(db, `select id, graph from workflow_versions where workspace_id = $1 and workflow_key = $2 and status = 'released' order by version_number desc limit 1`, [ws, key]);
  if (wf) return { graph: wf.graph, workflow_version_id: wf.id };
  const preset = PRESET_WORKFLOWS[key];
  if (!preset) throw new DomainError('business_rule', `Không có workflow cho loại agent ${agentType}`);
  return { graph: preset, workflow_version_id: null };
}

export type RunSnapshot = {
  graph: WorkflowGraph;
  config_snapshot: RunConfigSnapshot;
  agent_config_version_id: string | null;
  workflow_version_id: string | null;
};

export async function buildRunSnapshot(
  db: Db,
  ws: string,
  input: { agent_id: string; task_id?: string | null; video_id?: string | null; channel_id?: string | null; brief?: Record<string, unknown> | null },
): Promise<RunSnapshot> {
  const agent = await one<{ id: string; name: string; agent_type: string; current_config_version_id: string | null }>(db, `select id, name, agent_type, current_config_version_id from agents where id = $1 and workspace_id = $2`, [input.agent_id, ws]);
  if (!agent) throw new DomainError('not_found', 'Agent không tồn tại');
  if (!agent.current_config_version_id) throw new DomainError('business_rule', 'Agent chưa có phiên bản cấu hình');
  const acv = await one<{ id: string; config: unknown; hash: string; version_number: number }>(db, `select id, config, hash, version_number from agent_config_versions where id = $1 and workspace_id = $2`, [agent.current_config_version_id, ws]);
  if (!acv) throw new DomainError('not_found', 'Phiên bản cấu hình agent không tồn tại');
  const cfg = agentConfigSchema.parse(acv.config);

  const skills = cfg.skill_version_ids.length
    ? await q<{ id: string; skill_id: string; name: string; version_number: number; hash: string | null; status: string }>(
        db,
        `select sv.id, sv.skill_id, s.name, sv.version_number, sv.hash, sv.status from skill_versions sv join skills s on s.id = sv.skill_id where sv.workspace_id = $1 and sv.id = any($2)`,
        [ws, cfg.skill_version_ids],
      )
    : [];
  if (skills.length !== cfg.skill_version_ids.length) throw new DomainError('business_rule', 'Có phiên bản skill trong cấu hình không còn tồn tại');

  let task: { brief_snapshot: Record<string, unknown>; channel_ids: string[] } | null = null;
  if (input.task_id) task = await one(db, `select brief_snapshot, channel_ids from tasks where id = $1 and workspace_id = $2`, [input.task_id, ws]);
  const channelId = input.channel_id ?? task?.channel_ids?.[0] ?? cfg.target_channels[0] ?? null;
  const ch = channelId ? await one<{ brand_id: string }>(db, `select brand_id from channels where id = $1 and workspace_id = $2`, [channelId, ws]) : null;
  const layers = await loadLayersFor(db, ws, { brand_id: ch?.brand_id, channel_id: channelId, agent_id: agent.id, task_id: input.task_id, style_version_id: cfg.style_version_id });
  const resolved = resolveLayers(layers);
  const { graph, workflow_version_id } = await loadWorkflow(db, ws, cfg, agent.agent_type);

  return {
    graph,
    agent_config_version_id: acv.id,
    workflow_version_id,
    config_snapshot: {
      agent: { ...cfg, id: agent.id, config_version: acv.version_number, config_hash: acv.hash },
      agent_config_version_id: acv.id,
      skills: skills.map((s) => ({ id: s.id, skill_id: s.skill_id, name: s.name, version_number: s.version_number, hash: s.hash })),
      style: { style_version_id: cfg.style_version_id, resolved: resolved.values, sources: Object.fromEntries(Object.entries(resolved.fields).map(([k, f]) => [k, f.source])) },
      brief: input.brief ?? task?.brief_snapshot ?? null,
      video_id: input.video_id ?? null,
      extra: { channel_id: channelId, workflow_version_id, layer_violations: resolved.violations },
    },
  };
}
