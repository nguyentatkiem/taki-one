-- TAKI SEO AGENT OS · migration 001 · danh tính, dự án, website, vận hành nền
-- Quy ước: id text opaque; bảng nghiệp vụ có tenant_id; tiền bigint minor units + currency;
-- count int không âm; rate tính khi đọc (null khi mẫu số 0); thời gian timestamptz UTC.

-- Hàm bật RLS cho mọi bảng có tenant_id (trừ bảng hệ thống). Gọi lại được nhiều lần.
CREATE OR REPLACE FUNCTION taki_enable_rls() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  t text;
  system_tables text[] := ARRAY['tenants','users','sessions','login_attempts','jobs','outbox_events','inbox_receipts','dead_letters','memberships','demo_remote_posts','demo_faults','schema_migrations'];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'taki_app') THEN
    CREATE ROLE taki_app NOLOGIN;
  END IF;
  GRANT USAGE ON SCHEMA public TO taki_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO taki_app;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO taki_app;
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND tb.table_type = 'BASE TABLE'
  LOOP
    IF NOT (t = ANY(system_tables)) AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = t AND policyname = 'tenant_isolation') THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
      EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))', t);
    END IF;
  END LOOP;
  -- Bảng bất biến: không UPDATE/DELETE từ runtime role
  REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM taki_app;
END $$;

CREATE TABLE tenants (
  id text PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  currency text NOT NULL DEFAULT 'VND',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleting')),
  is_demo boolean NOT NULL DEFAULT true,
  two_person_rule boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  mfa_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  tenant_id text REFERENCES tenants(id),
  project_id text,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE TABLE login_attempts (
  email_hash text NOT NULL,
  ip text,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX login_attempts_idx ON login_attempts (email_hash, occurred_at);

CREATE TABLE memberships (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  user_id text NOT NULL REFERENCES users(id),
  roles text[] NOT NULL,
  -- null = mọi project của tenant; mảng = chỉ các project được giao
  project_ids text[],
  -- vai trò riêng theo project (ghi đè roles khi đang ở project đó)
  project_roles jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','invited')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id)
);

CREATE TABLE brands (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE projects (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  brand_id text,
  name text NOT NULL,
  industry text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('setup','active','paused','archived')),
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  owner_user_id text REFERENCES users(id),
  onboarding jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands (tenant_id, id)
);

CREATE TABLE sites (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  domain text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  verification_method text,
  cms_type text NOT NULL DEFAULT 'none' CHECK (cms_type IN ('none','wordpress','shopify','webflow','headless','static')),
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  default_locale text NOT NULL DEFAULT 'vi-VN',
  url_policy_version text NOT NULL DEFAULT 'urlpol_v1',
  modules text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('setup','active','paused','archived')),
  allowed_hosts text[] NOT NULL DEFAULT ARRAY[]::text[],
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, domain),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id)
);

CREATE TABLE site_locales (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  locale text NOT NULL,
  market text,
  path_prefix text NOT NULL DEFAULT '/',
  currency text NOT NULL DEFAULT 'VND',
  is_default boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, site_id, locale),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);

-- Hàng đợi job (bảng hệ thống: worker lấy job xuyên tenant, nhưng mỗi job mang tenant_id và được
-- kiểm tra scope trước khi chạy; job sai scope chuyển invalid_scope, T004).
CREATE TABLE jobs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text,
  queue text NOT NULL CHECK (queue IN ('sync','crawl','publish','agent','report','outbox','evaluator')),
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','done','failed','dead','cancelled','invalid_scope','blocked')),
  priority int NOT NULL DEFAULT 5,
  attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 5,
  run_after timestamptz NOT NULL,
  deadline timestamptz,
  lease_owner text,
  lease_until timestamptz,
  fence_token bigint NOT NULL DEFAULT 0,
  retry_class text,
  last_error text,
  result jsonb,
  correlation_id text NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (queue, dedupe_key)
);
CREATE INDEX jobs_claim_idx ON jobs (queue, state, run_after);
CREATE INDEX jobs_tenant_idx ON jobs (tenant_id, created_at DESC);

CREATE TABLE outbox_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text,
  aggregate_type text NOT NULL,
  aggregate_id text NOT NULL,
  aggregate_version int NOT NULL DEFAULT 1,
  type text NOT NULL,
  schema_version int NOT NULL DEFAULT 1,
  correlation_id text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL,
  published_at timestamptz
);
CREATE INDEX outbox_unpublished_idx ON outbox_events (published_at, occurred_at);

CREATE TABLE inbox_receipts (
  event_id text NOT NULL,
  consumer text NOT NULL,
  processed_at timestamptz NOT NULL,
  PRIMARY KEY (event_id, consumer)
);

CREATE TABLE dead_letters (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  source text NOT NULL,
  error_class text NOT NULL,
  redacted_payload jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  replayed_at timestamptz,
  replayed_by text
);

CREATE TABLE idempotency_keys (
  tenant_id text NOT NULL,
  key text NOT NULL,
  actor_id text NOT NULL,
  route text NOT NULL,
  request_hash text NOT NULL,
  completed boolean NOT NULL DEFAULT false,
  status_code int,
  response jsonb,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, key)
);

CREATE TABLE audit_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text,
  actor_id text NOT NULL,
  actor_name text,
  actor_type text NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user','agent','system')),
  action text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  summary text NOT NULL,
  before_redacted jsonb,
  after_redacted jsonb,
  trace_id text NOT NULL,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX audit_tenant_idx ON audit_events (tenant_id, occurred_at DESC);

CREATE TABLE alerts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text,
  site_id text,
  kind text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('critical','high','medium','low','info')),
  title text NOT NULL,
  detail text,
  source text NOT NULL,
  dedupe_key text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved','snoozed')),
  owner_user_id text,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  link text,
  first_seen timestamptz NOT NULL,
  last_seen timestamptz NOT NULL,
  resolved_at timestamptz,
  UNIQUE (tenant_id, dedupe_key)
);

CREATE TABLE incidents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text,
  severity text NOT NULL CHECK (severity IN ('sev1','sev2','sev3','sev4')),
  title text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','mitigated','resolved')),
  owner_user_id text,
  affected_scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  timeline jsonb NOT NULL DEFAULT '[]'::jsonb,
  opened_at timestamptz NOT NULL,
  resolved_at timestamptz
);

CREATE TABLE automation_freezes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  scope_type text NOT NULL CHECK (scope_type IN ('tenant','project','site')),
  scope_id text NOT NULL,
  reason text NOT NULL,
  frozen_by text NOT NULL,
  frozen_at timestamptz NOT NULL,
  active boolean NOT NULL DEFAULT true,
  lifted_by text,
  lifted_at timestamptz,
  lift_reason text
);

CREATE TABLE automation_policies (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  name text NOT NULL,
  autonomy_level text NOT NULL CHECK (autonomy_level IN ('observe','suggest','draft','reviewed_publish','bounded_auto')),
  allow_operations text[] NOT NULL,
  allowed_paths text[] NOT NULL DEFAULT ARRAY[]::text[],
  blocked_paths text[] NOT NULL DEFAULT ARRAY[]::text[],
  max_changed_urls_per_day int NOT NULL CHECK (max_changed_urls_per_day >= 0),
  monthly_ai_budget_minor bigint NOT NULL CHECK (monthly_ai_budget_minor >= 0),
  currency text NOT NULL,
  required_approver_roles text[] NOT NULL,
  two_person_rule boolean NOT NULL DEFAULT false,
  state text NOT NULL CHECK (state IN ('draft','pending_activation','active','revoked','superseded')),
  version int NOT NULL DEFAULT 1,
  proposed_by text NOT NULL,
  proposed_by_type text NOT NULL DEFAULT 'user' CHECK (proposed_by_type IN ('user','agent')),
  reviewed_by text,
  activated_by text,
  activated_at timestamptz,
  supersedes_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);

CREATE TABLE policy_revisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  policy_id text NOT NULL,
  version int NOT NULL,
  snapshot jsonb NOT NULL,
  author_id text NOT NULL,
  note text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, policy_id, version)
);

CREATE TABLE budgets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  category text NOT NULL CHECK (category IN ('llm','serp','keyword','crawl','render','ai_visibility','storage','backlink')),
  period_month text NOT NULL,
  cap_minor bigint NOT NULL CHECK (cap_minor >= 0),
  currency text NOT NULL,
  settled_minor bigint NOT NULL DEFAULT 0,
  reserved_minor bigint NOT NULL DEFAULT 0,
  forecast_minor bigint,
  forecast_confidence text,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, project_id, category, period_month)
);

CREATE TABLE budget_reservations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  budget_id text NOT NULL REFERENCES budgets(id),
  job_id text,
  purpose text NOT NULL,
  estimated_minor bigint NOT NULL,
  reserved_minor bigint NOT NULL,
  actual_minor bigint,
  state text NOT NULL CHECK (state IN ('reserved','settled','released')),
  release_reason text,
  created_at timestamptz NOT NULL,
  settled_at timestamptz
);

CREATE TABLE usage_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text,
  budget_id text,
  category text NOT NULL,
  units numeric NOT NULL,
  unit text NOT NULL,
  cost_minor bigint NOT NULL,
  currency text NOT NULL,
  source text NOT NULL,
  job_id text,
  occurred_at timestamptz NOT NULL
);

-- Agent: định nghĩa theo tenant (phiên bản prompt/model/tool allowlist), run, tool call.
CREATE TABLE agent_definitions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  mission text NOT NULL,
  inputs text NOT NULL,
  outputs text NOT NULL,
  limits text NOT NULL,
  tool_allowlist text[] NOT NULL,
  prompt_version text NOT NULL,
  model text NOT NULL,
  cost_limit_minor bigint NOT NULL,
  time_limit_s int NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','regression_required')),
  eval_status jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (tenant_id, code)
);

CREATE TABLE agent_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text,
  agent_code text NOT NULL,
  mission text NOT NULL,
  input_snapshot_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  input_hash text NOT NULL,
  tool_allowlist text[] NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','completed','blocked','needs_review','failed','cancelled')),
  output jsonb,
  validation_errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  provider text NOT NULL DEFAULT 'demo',
  model text,
  prompt_version text,
  cost_estimated_minor bigint NOT NULL DEFAULT 0,
  cost_actual_minor bigint,
  currency text NOT NULL DEFAULT 'VND',
  tokens_in int,
  tokens_out int,
  parent_run_id text,
  created_by text NOT NULL,
  stop_reason text,
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX agent_runs_idx ON agent_runs (tenant_id, project_id, created_at DESC);

CREATE TABLE tool_calls (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  seq int NOT NULL,
  tool text NOT NULL,
  input_redacted jsonb NOT NULL,
  output_summary text,
  allowed boolean NOT NULL,
  denied_reason text,
  duration_ms int,
  created_at timestamptz NOT NULL
);

-- CMS giả lập cho demo/test (đóng vai hệ thống remote; không thuộc tenant nên không có RLS).
CREATE TABLE demo_remote_posts (
  site_id text NOT NULL,
  remote_id text NOT NULL,
  marker text,
  slug text NOT NULL,
  title text NOT NULL,
  body_hash text NOT NULL,
  status text NOT NULL,
  remote_revision int NOT NULL DEFAULT 1,
  link text NOT NULL,
  modified_at timestamptz NOT NULL,
  modified_by text NOT NULL DEFAULT 'taki-gateway',
  PRIMARY KEY (site_id, remote_id)
);

CREATE TABLE demo_faults (
  site_id text NOT NULL,
  fault text NOT NULL CHECK (fault IN ('timeout_after_commit','timeout_before_commit','rate_limit','draft_only','server_error')),
  remaining int NOT NULL DEFAULT 1,
  PRIMARY KEY (site_id, fault)
);
