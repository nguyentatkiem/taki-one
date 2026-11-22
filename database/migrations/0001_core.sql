-- TAKI VIDEO AGENT, schema lõi (đặc tả mục 15 và 16)
-- Quy ước: UUID, mọi bảng nghiệp vụ có workspace_id, created_at, updated_at (UTC).
-- Quan hệ xuyên workspace bị chặn ở tầng dữ liệu bằng khoá ngoại ghép (workspace_id, id).
-- Tiền lưu số nguyên đơn vị nhỏ nhất (amount_minor) kèm currency.

create extension if not exists pgcrypto;

-- ============ Workspace, người dùng, phân quyền ============
create table workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 100),
  is_demo boolean not null default false,
  settings jsonb not null default '{}'::jsonb,
  revision int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  password_hash text,
  avatar_url text,
  is_demo boolean not null default false,
  disabled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table memberships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null references users(id),
  role text not null check (role in ('owner','manager','operator','reviewer','viewer')),
  channel_scope uuid[],            -- null = mọi kênh; mảng rỗng = không kênh nào
  grants text[] not null default '{}', -- quyền "theo cấp" phải cấp rõ
  revision int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, user_id)
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  workspace_id uuid references workspaces(id) on delete set null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table counters (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  key text not null,
  value bigint not null default 0,
  primary key (workspace_id, key)
);

-- ============ Thương hiệu, kênh, kết nối ============
create table brands (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 100),
  audience text,
  positioning text,
  products text,
  voice text,
  topics text[] not null default '{}',
  cta text,
  documents jsonb not null default '[]'::jsonb,
  content_rules text,
  manager_user_id uuid references users(id),
  status text not null default 'draft' check (status in ('draft','active','archived')),
  logo_url text,
  is_demo boolean not null default false,
  revision int not null default 1,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create index brands_ws_status on brands (workspace_id, status);

create table connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  provider text not null,            -- tiktok, facebook, local_render, macos_tts, claude_cli, manual, mock_*
  account_label text,
  capabilities jsonb not null default '{}'::jsonb, -- {cap: {supported, verified, checked_at, message}}
  scopes text[] not null default '{}',
  status text not null default 'not_connected'
    check (status in ('not_connected','connected','reconnect_required','error','disabled')),
  secret_ref text,                   -- chỉ lưu tham chiếu, không lưu secret
  expires_at timestamptz,
  last_checked_at timestamptz,
  last_check_result jsonb,
  manager_user_id uuid references users(id),
  is_mock boolean not null default false,
  is_demo boolean not null default false,
  revision int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id)
);

create table channels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  brand_id uuid not null,
  platform text not null check (platform in ('tiktok','facebook')),
  name text not null check (char_length(name) between 2 and 100),
  handle text,
  external_id text,
  external_id_source text check (external_id_source in ('adapter','manual')),
  language text not null default 'vi',
  timezone text not null default 'Asia/Ho_Chi_Minh',
  audience text,
  goal text,
  content_plan jsonb not null default '{}'::jsonb,
  connection_id uuid,
  status text not null default 'active' check (status in ('active','disconnected','archived')),
  is_demo boolean not null default false,
  revision int not null default 1,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, brand_id) references brands (workspace_id, id),
  foreign key (workspace_id, connection_id) references connections (workspace_id, id)
);
create unique index channels_verified_external on channels (workspace_id, platform, external_id)
  where external_id is not null and external_id_source = 'adapter';
create index channels_ws_brand on channels (workspace_id, brand_id);

create table publish_policies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  channel_id uuid not null,
  enabled boolean not null default false,
  daily_limit int not null default 0 check (daily_limit >= 0),
  reschedule_window_minutes int not null default 60 check (reschedule_window_minutes >= 0),
  conditions jsonb not null default '{}'::jsonb,
  enabled_by uuid references users(id),
  enabled_at timestamptz,
  revoked_at timestamptz,
  revision int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, channel_id),
  foreign key (workspace_id, channel_id) references channels (workspace_id, id)
);

-- ============ Radar thị trường ============
create table competitors (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  platform text not null check (platform in ('tiktok','facebook','youtube','instagram','other')),
  url text not null,
  normalized_url text not null,
  external_id text,
  handle text,
  name text,
  niche text,
  group_name text,
  tags text[] not null default '{}',
  schedule text not null default 'manual' check (schedule in ('manual','hourly','every_6h','daily','weekly')),
  status text not null default 'pending' check (status in ('pending','active','paused','error')),
  source_status text not null default 'unverified'
    check (source_status in ('unverified','ok','error','unsupported','not_connected')),
  last_collected_at timestamptz,
  last_error text,
  is_demo boolean not null default false,
  revision int not null default 1,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, normalized_url)
);
create unique index competitors_ext on competitors (workspace_id, platform, external_id) where external_id is not null;

create table reference_videos (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  competitor_id uuid,
  platform text not null,
  external_id text not null,
  url text not null,
  title text,
  thumbnail_url text,
  published_at timestamptz,
  duration_s int,
  language text,
  topic text,
  source text not null,              -- adapter id, manual, demo
  availability text not null default 'available'
    check (availability in ('available','private','deleted','unsupported')),
  transcript jsonb,
  is_demo boolean not null default false,
  saved boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, platform, external_id),
  foreign key (workspace_id, competitor_id) references competitors (workspace_id, id)
);

create table metric_snapshots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  reference_video_id uuid,
  publication_id uuid,
  channel_id uuid,
  observed_at timestamptz not null,
  published_at timestamptz,
  metrics jsonb not null default '{}'::jsonb, -- {views, likes, comments, shares, ...} mỗi chỉ số có thể null
  source text not null,
  collection_method text not null check (collection_method in ('adapter','manual','import','demo','mock')),
  completeness numeric(4,3) check (completeness between 0 and 1),
  error_code text,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  check (num_nonnulls(reference_video_id, publication_id, channel_id) = 1)
);
create index snapshots_ref on metric_snapshots (workspace_id, reference_video_id, observed_at);
create index snapshots_pub on metric_snapshots (workspace_id, publication_id, observed_at);
create index snapshots_channel on metric_snapshots (workspace_id, channel_id, observed_at);

create table reference_analyses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  reference_video_id uuid not null,
  kind text not null check (kind in ('hook','structure','pacing','character','topic')),
  status text not null default 'queued' check (status in ('queued','running','succeeded','failed','canceled')),
  content jsonb,
  performer_type text not null check (performer_type in ('ai','human','mock')),
  performed_by text not null,        -- tên model hoặc user id
  version int not null default 1,
  confirmed boolean not null default false,
  confirmed_by uuid references users(id),
  estimated_cost_minor bigint,
  currency text,
  job_id uuid,
  error text,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, reference_video_id) references reference_videos (workspace_id, id)
);

-- ============ Cơ hội và nhiệm vụ ============
create table opportunities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  title text not null,
  topic text,
  brand_id uuid,
  reference_ids uuid[] not null default '{}',
  brief jsonb not null default '{}'::jsonb,
  window_start timestamptz,
  window_end timestamptz,
  window_source text check (window_source in ('user','system')),
  scores jsonb not null default '{}'::jsonb,       -- {burst, fit, timeliness, priority, fit_components, evidence}
  confidence text check (confidence in ('low','medium','high')),
  algorithm_version text,
  scored_at timestamptz,
  status text not null default 'new'
    check (status in ('new','evaluating','selected','assigned','skipped','expired')),
  is_demo boolean not null default false,
  revision int not null default 1,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, brand_id) references brands (workspace_id, id)
);
create index opps_ws_status on opportunities (workspace_id, status);

-- ============ Skill, phong cách, agent ============
create table skills (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null,
  type text not null,                -- analysis, script, prompt, media, edit, qa, measure, ...
  description text,
  owner_user_id uuid references users(id),
  cloned_from_version_id uuid,
  is_demo boolean not null default false,
  archived_at timestamptz,
  revision int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id)
);

create table skill_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  skill_id uuid not null,
  version_number int not null,
  base_version_id uuid,
  input_schema jsonb not null default '{}'::jsonb,
  output_schema jsonb not null default '{}'::jsonb,
  instructions text not null default '',
  decision_rules jsonb not null default '[]'::jsonb,
  required_capabilities text[] not null default '{}',
  quality_rubric jsonb not null default '{}'::jsonb,
  test_cases jsonb not null default '[]'::jsonb,
  sources jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft','testing','released','deprecated')),
  change_note text,
  owner_user_id uuid references users(id),
  hash text,
  released_at timestamptz,
  released_by uuid references users(id),
  archived_at timestamptz,
  is_demo boolean not null default false,
  revision int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (skill_id, version_number),
  foreign key (workspace_id, skill_id) references skills (workspace_id, id)
);

create table skill_test_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  skill_version_id uuid not null,
  status text not null default 'queued' check (status in ('queued','running','passed','failed','error')),
  results jsonb not null default '[]'::jsonb,
  summary jsonb,
  job_id uuid,
  started_at timestamptz,
  finished_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, skill_version_id) references skill_versions (workspace_id, id)
);

create table styles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null,
  video_type text,
  brand_id uuid,
  thumbnail_url text,
  description text,
  is_demo boolean not null default false,
  archived_at timestamptz,
  revision int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, brand_id) references brands (workspace_id, id)
);

create table style_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  style_id uuid not null,
  version_label text not null,       -- ví dụ 2.3
  version_number int not null,
  config jsonb not null default '{}'::jsonb, -- {content, visual, character, editing, text, audio, output}
  locked_fields text[] not null default '{}',
  asset_refs uuid[] not null default '{}',
  status text not null default 'draft' check (status in ('draft','testing','released','deprecated')),
  change_note text,
  hash text,
  released_at timestamptz,
  released_by uuid references users(id),
  is_demo boolean not null default false,
  revision int not null default 1,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (style_id, version_number),
  foreign key (workspace_id, style_id) references styles (workspace_id, id)
);

-- Lớp kế thừa cấu hình: system → brand → channel → agent → task
create table config_layers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  scope_type text not null check (scope_type in ('system','brand','channel','agent','task')),
  scope_id uuid,
  values jsonb not null default '{}'::jsonb,       -- đường dẫn phẳng: {"text.font": "Inter"}
  locked_fields text[] not null default '{}',
  revision int not null default 1,
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, scope_type, scope_id)
);

create table agent_types (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references workspaces(id) on delete cascade, -- null = preset hệ thống
  key text not null,
  name text not null,
  description text,
  config_schema jsonb not null default '{}'::jsonb,
  required_capabilities text[] not null default '{}',
  default_workflow_key text not null,
  is_preset boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index agent_types_key on agent_types (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), key);

create table workflow_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  workflow_key text not null,
  version_number int not null,
  graph jsonb not null,              -- {steps:[{key, capability, depends_on, timeout_s, retry, input_map, output_schema, paid}]}
  status text not null default 'released' check (status in ('draft','released','deprecated')),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, workflow_key, version_number)
);

create table agents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null,
  agent_type text not null,
  description text,
  status text not null default 'draft' check (status in ('draft','ready','active','paused','stopped')),
  mode text not null default 'guided' check (mode in ('guided','auto_production','policy_publish')),
  current_config_version_id uuid,
  escalation_owner uuid references users(id),
  is_demo boolean not null default false,
  revision int not null default 1,
  archived_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id)
);

create table agent_config_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  agent_id uuid not null,
  version_number int not null,
  config jsonb not null,             -- đủ các trường bắt buộc mục 10
  hash text not null,
  change_note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (agent_id, version_number),
  foreign key (workspace_id, agent_id) references agents (workspace_id, id)
);

create table channel_agent_assignments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  channel_id uuid not null,
  agent_id uuid not null,
  task_type text,
  topic text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, channel_id) references channels (workspace_id, id),
  foreign key (workspace_id, agent_id) references agents (workspace_id, id)
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  opportunity_id uuid,
  agent_id uuid,
  title text not null,
  brief_snapshot jsonb not null default '{}'::jsonb,
  channel_ids uuid[] not null default '{}',
  variants int not null default 1 check (variants between 1 and 10),
  variant_of_task_id uuid,
  budget_minor bigint,
  currency text,
  status text not null default 'draft'
    check (status in ('draft','queued','running','completed','failed','cancel_requested','canceled')),
  idempotency_key text,
  created_by uuid references users(id),
  is_demo boolean not null default false,
  revision int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, idempotency_key),
  foreign key (workspace_id, opportunity_id) references opportunities (workspace_id, id),
  foreign key (workspace_id, agent_id) references agents (workspace_id, id)
);
create index tasks_ws_status on tasks (workspace_id, status);

create table runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  task_id uuid,
  agent_id uuid,
  video_id uuid,
  agent_config_version_id uuid,
  kind text not null default 'production' check (kind in ('production','scene_regenerate','test','preview','render')),
  config_snapshot jsonb not null default '{}'::jsonb,
  graph_snapshot jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in ('queued','running','succeeded','failed','cancel_requested','canceled')),
  trigger text not null default 'manual',
  error jsonb,
  started_at timestamptz,
  finished_at timestamptz,
  created_by uuid references users(id),
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, task_id) references tasks (workspace_id, id),
  foreign key (workspace_id, agent_id) references agents (workspace_id, id),
  foreign key (workspace_id, agent_config_version_id) references agent_config_versions (workspace_id, id)
);
create index runs_ws_status on runs (workspace_id, status, created_at);

create table step_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  run_id uuid not null,
  step_key text not null,
  attempt int not null default 1,
  status text not null default 'pending'
    check (status in ('pending','running','succeeded','failed','skipped','canceled')),
  capability text,
  provider text,
  input jsonb,                       -- đã che bí mật
  output jsonb,
  error jsonb,
  cost_minor bigint,
  currency text,
  provider_request_id text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (run_id, step_key, attempt),
  foreign key (workspace_id, run_id) references runs (workspace_id, id)
);

-- ============ Xưởng sản xuất ============
create table videos (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  code text not null,
  title text not null,
  goal text,
  brand_id uuid,
  channel_id uuid,
  agent_id uuid,
  opportunity_id uuid,
  task_id uuid,
  style_version_id uuid,
  stage text not null default 'idea'
    check (stage in ('idea','script','assets','generating','editing','checking','awaiting_review','done')),
  exec_state text not null default 'idle' check (exec_state in ('idle','running','failed','paused')),
  brief jsonb not null default '{}'::jsonb,
  provenance jsonb not null default '{}'::jsonb,
  current_version_id uuid,
  current_script_revision_id uuid,
  thumbnail_url text,
  is_demo boolean not null default false,
  revision int not null default 1,
  archived_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, code),
  foreign key (workspace_id, brand_id) references brands (workspace_id, id),
  foreign key (workspace_id, channel_id) references channels (workspace_id, id),
  foreign key (workspace_id, agent_id) references agents (workspace_id, id),
  foreign key (workspace_id, opportunity_id) references opportunities (workspace_id, id),
  foreign key (workspace_id, task_id) references tasks (workspace_id, id),
  foreign key (workspace_id, style_version_id) references style_versions (workspace_id, id)
);
create index videos_ws_stage on videos (workspace_id, stage, created_at);
create index videos_ws_channel on videos (workspace_id, channel_id);

alter table runs add foreign key (workspace_id, video_id) references videos (workspace_id, id);

create table script_revisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  video_id uuid not null,
  revision_number int not null,
  content jsonb not null,            -- {hook, lines:[{scene_order, text}], cta}
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (video_id, revision_number),
  foreign key (workspace_id, video_id) references videos (workspace_id, id)
);

create table scenes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  video_id uuid not null,
  order_index int not null,
  current_revision_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (video_id, order_index),
  foreign key (workspace_id, video_id) references videos (workspace_id, id)
);

create table scene_revisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  scene_id uuid not null,
  revision_number int not null,
  duration_ms int,
  dialogue text,
  prompt text,
  asset_refs uuid[] not null default '{}',
  audio jsonb,
  output_key text,
  output_checksum text,
  config_hash text,
  status text not null default 'pending' check (status in ('pending','generating','ready','failed')),
  run_id uuid,
  error jsonb,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (scene_id, revision_number),
  foreign key (workspace_id, scene_id) references scenes (workspace_id, id),
  foreign key (workspace_id, run_id) references runs (workspace_id, id)
);

create table video_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  video_id uuid not null,
  version_number int not null,
  label text,
  status text not null default 'draft'
    check (status in ('draft','rendering','checking','review_required','approved','failed','changes_requested','rejected')),
  media_key text,
  checksum text,
  duration_ms int,
  width int,
  height int,
  caption text,
  thumbnail_key text,
  script_revision_id uuid,
  scene_revision_ids uuid[] not null default '{}',
  asset_version_ids uuid[] not null default '{}',
  run_id uuid,
  resolved_config jsonb not null default '{}'::jsonb,
  qa_report jsonb,                   -- {blockers:[], warnings:[], checks:[], review_required:bool}
  is_demo boolean not null default false,
  revision int not null default 1,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (video_id, version_number),
  foreign key (workspace_id, video_id) references videos (workspace_id, id),
  foreign key (workspace_id, run_id) references runs (workspace_id, id),
  foreign key (workspace_id, script_revision_id) references script_revisions (workspace_id, id)
);
create index vv_ws_status on video_versions (workspace_id, status);

alter table videos add foreign key (workspace_id, current_version_id) references video_versions (workspace_id, id) deferrable initially deferred;

create table video_comments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  video_version_id uuid not null,
  timecode_ms int check (timecode_ms >= 0),
  body text not null check (char_length(body) between 1 and 2000),
  author_id uuid references users(id),
  resolved boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, video_version_id) references video_versions (workspace_id, id)
);

-- ============ Duyệt và xuất bản ============
create table approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  subject_type text not null check (subject_type in ('video_version','publication','opportunity')),
  subject_id uuid not null,
  subject_version int not null,
  payload_hash text not null,
  gate text not null check (gate in ('idea','video','publication')),
  reviewer_id uuid references users(id),       -- người được giao duyệt
  decided_by uuid references users(id),
  decision text not null default 'pending'
    check (decision in ('pending','approved','changes_requested','rejected','invalidated')),
  reason text,
  decided_at timestamptz,
  due_at timestamptz,
  invalidated_at timestamptz,
  invalidated_reason text,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create index approvals_ws_decision on approvals (workspace_id, decision, gate);
create index approvals_subject on approvals (workspace_id, subject_type, subject_id);

create table publications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  video_version_id uuid not null,
  channel_id uuid not null,
  caption text,
  thumbnail_key text,
  scheduled_at timestamptz,
  status text not null default 'draft'
    check (status in ('draft','scheduled','submitting','processing','published','blocked','failed','unknown','canceled')),
  mode text not null default 'direct' check (mode in ('direct','manual')),
  approval_id uuid,
  external_post_id text,
  external_url text,
  published_at timestamptz,
  confirmed_by uuid references users(id),
  confirmed_method text check (confirmed_method in ('platform','manual')),
  blocked_reason text,
  last_error jsonb,
  locked_by text,
  locked_until timestamptz,
  is_demo boolean not null default false,
  revision int not null default 1,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, video_version_id) references video_versions (workspace_id, id),
  foreign key (workspace_id, channel_id) references channels (workspace_id, id),
  foreign key (workspace_id, approval_id) references approvals (workspace_id, id)
);
create index pubs_ws_status_time on publications (workspace_id, status, scheduled_at);

alter table metric_snapshots add foreign key (workspace_id, reference_video_id) references reference_videos (workspace_id, id);
alter table metric_snapshots add foreign key (workspace_id, publication_id) references publications (workspace_id, id);
alter table metric_snapshots add foreign key (workspace_id, channel_id) references channels (workspace_id, id);

create table publish_attempts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  publication_id uuid not null,
  idempotency_key text not null unique,
  provider text not null,
  provider_id text,                  -- external_post_id hoặc mã xử lý của nhà cung cấp
  request_id text,
  response_state text not null default 'submitting'
    check (response_state in ('submitting','processing','confirmed','failed','unknown','reconciled_absent')),
  response jsonb,
  worker_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, publication_id) references publications (workspace_id, id)
);

create table export_packages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  publication_id uuid not null,
  storage_key text not null,
  checklist jsonb not null default '[]'::jsonb,
  created_by uuid references users(id),
  downloaded_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, publication_id) references publications (workspace_id, id)
);

-- ============ Học cải tiến ============
create table experiments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  title text not null,
  observation text,
  sample jsonb not null default '{}'::jsonb,
  hypothesis text not null,
  variable text not null,
  primary_metric text not null,
  eval_window_hours int not null default 168,
  stop_conditions text,
  design jsonb not null default '{}'::jsonb,   -- {control:{...}, treatment:{...}, randomized:bool, note}
  reviewer_id uuid references users(id),
  status text not null default 'proposed'
    check (status in ('proposed','approved','running','evaluated','adopted','rejected','inconclusive')),
  budget_minor bigint,
  currency text,
  conclusion jsonb,
  target_type text check (target_type in ('skill','style')),
  target_id uuid,
  result_version_id uuid,
  is_demo boolean not null default false,
  revision int not null default 1,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id)
);

-- ============ Kho tài nguyên ============
create table assets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  brand_id uuid,
  type text not null check (type in ('video','image','audio','font','character','voice','document','template')),
  name text not null,
  category text,
  tags text[] not null default '{}',
  source_url text,
  source_note text,
  owner_user_id uuid references users(id),
  license_note text,
  consent_reference text,
  permitted_channels text[] not null default '{}',
  rights_status text not null default 'unconfirmed'
    check (rights_status in ('unconfirmed','allowed','restricted','expired')),
  expires_at timestamptz,
  status text not null default 'processing' check (status in ('processing','ready','failed','archived')),
  current_version_id uuid,
  is_demo boolean not null default false,
  revision int not null default 1,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, brand_id) references brands (workspace_id, id)
);
create index assets_ws_type on assets (workspace_id, type, status);

create table asset_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  asset_id uuid not null,
  version_number int not null,
  storage_key text,
  checksum text,
  mime text,
  size_bytes bigint,
  meta jsonb not null default '{}'::jsonb,
  status text not null default 'processing' check (status in ('processing','ready','failed','archived')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (asset_id, version_number),
  foreign key (workspace_id, asset_id) references assets (workspace_id, id)
);
create unique index asset_versions_checksum on asset_versions (workspace_id, checksum) where checksum is not null;

-- ============ Ngân sách, chi phí ============
create table budgets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  scope_type text not null check (scope_type in ('workspace','agent','task','experiment')),
  scope_id uuid,
  period text not null check (period in ('daily','monthly','total')),
  limit_minor bigint not null check (limit_minor >= 0),
  currency text not null default 'VND',
  revision int not null default 1,
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, scope_type, scope_id, period, currency)
);

create table cost_ledger (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  entry_type text not null check (entry_type in ('estimated','reserved','actual','refunded','released')),
  provider text not null,
  request_id text,
  reservation_id uuid,               -- trỏ dòng reserved gốc khi settle/release
  amount_minor bigint not null,
  currency text not null,
  is_estimate boolean not null default false,  -- provider không trả actual
  task_id uuid,
  run_id uuid,
  step_run_id uuid,
  agent_id uuid,
  experiment_id uuid,
  note text,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, task_id) references tasks (workspace_id, id),
  foreign key (workspace_id, run_id) references runs (workspace_id, id)
);
create index cost_ws_time on cost_ledger (workspace_id, created_at);
create index cost_ws_run on cost_ledger (workspace_id, run_id);

-- ============ Hàng đợi, outbox, sự kiện ============
create table jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references workspaces(id) on delete cascade,
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','running','succeeded','failed','dead','canceled')),
  run_at timestamptz not null default now(),
  attempts int not null default 0,
  max_attempts int not null default 3,
  dedupe_key text unique,
  lease_owner text,
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  last_error jsonb,
  result jsonb,
  correlation_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index jobs_ready on jobs (status, run_at);

create table outbox_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references workspaces(id) on delete cascade,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  correlation_id text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index outbox_pending on outbox_events (processed_at) where processed_at is null;

create table event_consumptions (
  event_id uuid not null references outbox_events(id) on delete cascade,
  consumer text not null,
  consumed_at timestamptz not null default now(),
  primary key (event_id, consumer)
);

create table idempotency_keys (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  key text not null,
  scope text not null,
  response jsonb,
  created_at timestamptz not null default now(),
  primary key (workspace_id, scope, key)
);

-- ============ Nhật ký, thông báo, sự cố ============
create table audit_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references workspaces(id) on delete cascade,
  actor_id uuid references users(id),
  actor_type text not null default 'user' check (actor_type in ('user','worker','system')),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  before jsonb,
  after jsonb,
  request_id text,
  created_at timestamptz not null default now()
);
create index audit_ws_time on audit_events (workspace_id, created_at desc);
create index audit_entity on audit_events (workspace_id, entity_type, entity_id);

create table notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid references users(id),          -- người phụ trách
  kind text not null,
  severity text not null default 'info' check (severity in ('info','warning','error','critical')),
  title text not null,
  body text,
  link text,
  entity_type text,
  entity_id uuid,
  read_at timestamptz,
  resolved_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
create index notif_ws_user on notifications (workspace_id, user_id, read_at);

create table incidents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  title text not null,
  severity text not null default 'warning' check (severity in ('info','warning','error','critical')),
  status text not null default 'open' check (status in ('open','acknowledged','resolved')),
  source text not null,
  owner_id uuid references users(id),
  entity_type text,
  entity_id uuid,
  detail jsonb,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz
);

-- Nhật ký audit không được sửa, xoá bằng ứng dụng
create or replace function forbid_audit_mutation() returns trigger language plpgsql as $$
begin
  raise exception 'audit_events là bảng chỉ ghi thêm';
end $$;
create trigger audit_no_update before update or delete on audit_events
  for each row when (current_setting('tva.allow_audit_purge', true) is distinct from 'on')
  execute function forbid_audit_mutation();
