-- TAKI ADS AI OS · migration 001 · lõi đa doanh nghiệp
-- Quy ước: id opaque text; mọi bảng nghiệp vụ có tenant_id, created_at, updated_at, version.
-- Tiền: bigint minor units + currency ISO. Thời điểm: timestamptz UTC.
-- Khoá ngoại giữa bảng tenant gồm cả tenant_id để không thể trỏ chéo tenant.

CREATE TABLE tenants (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 160),
  legal_name text,
  sector text,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  currency text NOT NULL DEFAULT 'VND' CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  four_eyes boolean NOT NULL DEFAULT true,
  is_demo boolean NOT NULL DEFAULT true,
  onboarding jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

CREATE TABLE users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  phone_masked text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

CREATE TABLE memberships (
  id text NOT NULL,
  tenant_id text NOT NULL REFERENCES tenants(id),
  user_id text NOT NULL REFERENCES users(id),
  roles text[] NOT NULL,
  scope_json jsonb NOT NULL DEFAULT '{"brand_ids":null,"account_ids":null}'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','revoked')),
  invited_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id)
);

CREATE TABLE sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  tenant_id text REFERENCES tenants(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE TABLE login_attempts (
  id bigserial PRIMARY KEY,
  email_hash text NOT NULL,
  ip text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE brands (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  parent_brand_id text,
  owner_id text REFERENCES users(id),
  description text,
  branches jsonb NOT NULL DEFAULT '[]'::jsonb,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_brand_id) REFERENCES brands(tenant_id, id)
);

CREATE TABLE products (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  brand_id text NOT NULL,
  sku text NOT NULL,
  name text NOT NULL,
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  variable_cost_minor bigint NOT NULL DEFAULT 0 CHECK (variable_cost_minor >= 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  capacity_daily integer CHECK (capacity_daily >= 0),
  inventory integer CHECK (inventory >= 0),
  status text NOT NULL DEFAULT 'active',
  current_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sku),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands(tenant_id, id)
);

CREATE TABLE product_versions (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  product_id text NOT NULL,
  version_no integer NOT NULL,
  effective_at timestamptz NOT NULL,
  values_json jsonb NOT NULL,
  verified_by text REFERENCES users(id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, product_id, version_no),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id)
);

CREATE TABLE offers (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  product_id text NOT NULL,
  name text NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  conditions text,
  discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','expired','archived')),
  claim_ids text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (end_at > start_at),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id)
);

CREATE TABLE documents (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  storage_key text NOT NULL,
  mime text NOT NULL,
  size_bytes bigint NOT NULL DEFAULT 0,
  checksum text NOT NULL,
  state text NOT NULL CHECK (state IN ('uploaded','scanning','extracting','indexed','reviewed','rejected')),
  source_uri text,
  product_id text,
  effective_from date,
  expires_at date,
  uploaded_by text REFERENCES users(id),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, checksum)
);

CREATE TABLE knowledge_claims (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL,
  product_id text,
  subject text NOT NULL,
  claim_key text NOT NULL,
  value text NOT NULL,
  source_span text NOT NULL,
  valid_from date NOT NULL,
  valid_until date,
  verification text NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified','verified','rejected','expired','conflict')),
  reviewer_id text REFERENCES users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);

CREATE TABLE knowledge_conflicts (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  claim_ids text[] NOT NULL,
  subject text NOT NULL,
  impact_scope text NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','resolved','needs_info')),
  resolution jsonb,
  resolved_by text REFERENCES users(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE goal_plans (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  scope_brand_id text,
  period_start date NOT NULL,
  period_end date NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','validated','approved','active','closed','superseded')),
  plan_version integer NOT NULL DEFAULT 1,
  approved_version integer,
  owner_id text REFERENCES users(id),
  approved_by text REFERENCES users(id),
  assumptions jsonb NOT NULL DEFAULT '{}'::jsonb,
  decomposition jsonb NOT NULL DEFAULT '{}'::jsonb,
  feasibility jsonb NOT NULL DEFAULT '{}'::jsonb,
  natural_input text,
  effective_from timestamptz,
  supersedes_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (period_end >= period_start)
);
-- Không hai plan active cùng scope và kỳ chồng nhau
CREATE UNIQUE INDEX goal_plans_one_active ON goal_plans (tenant_id, coalesce(scope_brand_id,'*'), period_start) WHERE state = 'active';

CREATE TABLE goal_metrics (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  plan_id text NOT NULL,
  metric_key text NOT NULL,
  target numeric NOT NULL,
  unit text NOT NULL,
  floor_value numeric,
  ceiling_value numeric,
  source_id text,
  basis text NOT NULL CHECK (basis IN ('platform','business','internal')),
  priority integer NOT NULL CHECK (priority BETWEEN 1 AND 99),
  tolerance numeric NOT NULL DEFAULT 0.05,
  owner_id text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, plan_id, metric_key),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES goal_plans(tenant_id, id)
);

CREATE TABLE connections (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  provider text NOT NULL CHECK (provider IN ('meta','tiktok','google','ga4','crm','orders','webhook')),
  label text NOT NULL,
  secret_ref text, -- chỉ là tham chiếu secret manager, không phải token
  status text NOT NULL CHECK (status IN ('healthy','expired','read_only','revoked','error','pending')),
  granted_scopes text[] NOT NULL DEFAULT '{}',
  oauth_state_hash text,
  oauth_state_expires_at timestamptz,
  is_demo boolean NOT NULL DEFAULT true,
  revoked_at timestamptz,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE ad_accounts (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  connection_id text NOT NULL,
  brand_id text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('meta','tiktok','google')),
  external_id text NOT NULL,
  name text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  timezone text NOT NULL,
  connection_state text NOT NULL CHECK (connection_state IN ('healthy','expired','read_only','revoked','error','pending')),
  write_enabled boolean NOT NULL DEFAULT false,
  autonomy text NOT NULL DEFAULT 'observation' CHECK (autonomy IN ('observation','recommend','bounded','portfolio')),
  last_sync_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (provider, external_id),
  FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands(tenant_id, id)
);

CREATE TABLE capability_snapshots (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  account_id text NOT NULL,
  api_version text NOT NULL,
  capabilities jsonb NOT NULL, -- {key: {state, reason}}
  checked_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ad_accounts(tenant_id, id)
);

CREATE TABLE ad_entities (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  account_id text NOT NULL,
  external_id text NOT NULL,
  parent_id text,
  entity_type text NOT NULL CHECK (entity_type IN ('campaign','ad_set','ad_group','asset_group','ad','creative','keyword')),
  name text NOT NULL,
  objective text,
  campaign_type text,
  delivery_status text NOT NULL DEFAULT 'active',
  learning_state text,
  daily_budget_minor bigint CHECK (daily_budget_minor >= 0),
  lifetime_budget_minor bigint,
  bid_strategy text,
  currency text NOT NULL,
  product_id text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  config_hash text NOT NULL,
  config_version integer NOT NULL DEFAULT 1,
  automation_owner text, -- ownership registry: rule:<id> | native:<name> | human
  experiment_lock_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (account_id, external_id, entity_type),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ad_accounts(tenant_id, id)
);
CREATE INDEX ad_entities_parent ON ad_entities (tenant_id, parent_id);

CREATE TABLE config_changes (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  entity_id text NOT NULL,
  source text NOT NULL CHECK (source IN ('human','native','system','agent')),
  actor text,
  field text NOT NULL,
  before_value text,
  after_value text,
  config_version integer NOT NULL,
  occurred_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES ad_entities(tenant_id, id)
);

CREATE TABLE data_sources (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  connection_id text,
  connector_type text NOT NULL,
  name text NOT NULL,
  mapping_version integer NOT NULL DEFAULT 1,
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  cadence_minutes integer NOT NULL CHECK (cadence_minutes > 0),
  watermark timestamptz,
  status text NOT NULL CHECK (status IN ('connected','needs_mapping','delayed','error','disconnected')),
  currency text,
  timezone text,
  quality_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE metric_snapshots (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  source_id text,
  published_at timestamptz NOT NULL,
  data_as_of timestamptz NOT NULL,
  completeness numeric NOT NULL DEFAULT 1,
  notes text,
  UNIQUE (tenant_id, id)
);

CREATE TABLE metric_facts (
  id bigserial PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  entity_id text NOT NULL,
  account_id text NOT NULL,
  provider text NOT NULL,
  metric_key text NOT NULL,
  date date NOT NULL,
  value numeric NOT NULL,
  dimensions_key text NOT NULL DEFAULT '',
  attribution text NOT NULL DEFAULT 'platform_default',
  time_basis text NOT NULL DEFAULT 'impression',
  snapshot_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES ad_entities(tenant_id, id)
);
-- Khoá tự nhiên: upsert không cộng trùng khi chạy lại
CREATE UNIQUE INDEX metric_facts_natural ON metric_facts (tenant_id, entity_id, metric_key, date, dimensions_key, attribution, time_basis);
CREATE INDEX metric_facts_report ON metric_facts (tenant_id, account_id, date);

CREATE TABLE sync_jobs (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  source_id text NOT NULL,
  window_start date NOT NULL,
  window_end date NOT NULL,
  cursor text,
  watermark timestamptz,
  state text NOT NULL CHECK (state IN ('queued','running','success','partial','failed')),
  accepted integer NOT NULL DEFAULT 0,
  rejected integer NOT NULL DEFAULT 0,
  error_samples jsonb NOT NULL DEFAULT '[]'::jsonb,
  request_id text,
  snapshot_id text,
  requested_by text,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, source_id) REFERENCES data_sources(tenant_id, id)
);

CREATE TABLE quality_findings (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  source_id text NOT NULL,
  check_type text NOT NULL CHECK (check_type IN ('freshness','completeness','duplicates','reconciliation','schema')),
  severity text NOT NULL CHECK (severity IN ('P1','P2','P3')),
  title text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','assigned','resolved')),
  assignee_id text REFERENCES users(id),
  blocked_decision_ids text[] NOT NULL DEFAULT '{}',
  policy_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, source_id) REFERENCES data_sources(tenant_id, id)
);

CREATE TABLE webhook_receipts (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  source_id text NOT NULL,
  event_id text NOT NULL,
  received_at timestamptz NOT NULL,
  duplicate boolean NOT NULL DEFAULT false,
  payload_hash text NOT NULL
);
CREATE INDEX webhook_receipts_event ON webhook_receipts (tenant_id, source_id, event_id);

CREATE TABLE leads (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  crm_id text NOT NULL,
  source_event_id text NOT NULL,
  brand_id text,
  channel text,
  campaign_entity_id text,
  status text NOT NULL CHECK (status IN ('raw','contacted','qualified','disqualified','converted')),
  qualified_at timestamptz,
  qualification_reason text,
  source_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_event_id)
);
CREATE INDEX leads_report ON leads (tenant_id, created_at);

CREATE TABLE lead_status_history (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  lead_id text NOT NULL,
  from_status text,
  to_status text NOT NULL,
  changed_at timestamptz NOT NULL,
  changed_by text,
  FOREIGN KEY (tenant_id, lead_id) REFERENCES leads(tenant_id, id)
);

CREATE TABLE customers (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  crm_id text NOT NULL,
  first_valid_order_at timestamptz,
  identity_ref text, -- tham chiếu vùng PII riêng
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, crm_id)
);

-- Vùng PII riêng, chỉ người có pii.export mới đọc
CREATE TABLE customer_pii (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text,
  email text,
  phone text,
  consent jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (tenant_id, id)
);

CREATE TABLE orders (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  source text NOT NULL,
  external_id text NOT NULL,
  customer_id text,
  product_id text,
  brand_id text,
  gross_minor bigint NOT NULL CHECK (gross_minor >= 0),
  discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  refunded_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  net_minor bigint NOT NULL,
  currency text NOT NULL,
  state text NOT NULL CHECK (state IN ('paid','pending','refunded','cancelled')),
  ordered_at timestamptz NOT NULL,
  refunded_at timestamptz,
  is_new_customer boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source, external_id)
);
CREATE INDEX orders_report ON orders (tenant_id, ordered_at);

CREATE TABLE touchpoints (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_id text NOT NULL,
  channel text NOT NULL,
  campaign_entity_id text,
  occurred_at timestamptz NOT NULL,
  platform_claimed boolean NOT NULL DEFAULT false,
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id)
);

CREATE TABLE attribution_assignments (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_id text NOT NULL,
  touchpoint_id text,
  channel text,
  campaign_entity_id text,
  model_version text NOT NULL,
  weight numeric NOT NULL CHECK (weight >= 0 AND weight <= 1),
  amount_minor bigint NOT NULL,
  confidence numeric,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id)
);

CREATE TABLE unmatched_records (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  record_type text NOT NULL,
  source text NOT NULL,
  external_ref text NOT NULL,
  amount_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL,
  reason text NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','matched','dismissed')),
  occurred_at timestamptz NOT NULL,
  resolution jsonb,
  UNIQUE (tenant_id, source, external_ref)
);

CREATE TABLE platform_conversion_claims (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  provider text NOT NULL,
  order_external_id text,
  value_minor bigint NOT NULL,
  currency text NOT NULL,
  attribution_window text NOT NULL,
  claimed_at timestamptz NOT NULL
);

CREATE TABLE conversion_outbox (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  event_id text NOT NULL,
  target text NOT NULL,
  payload_hash text NOT NULL,
  consent_ref text,
  source_state text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','sent','acknowledged','failed','skipped_no_consent')),
  attempts integer NOT NULL DEFAULT 0,
  receipt text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, event_id, target)
);

CREATE TABLE alert_rules (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  category text NOT NULL,
  metric_key text,
  comparison text,
  window_hours integer NOT NULL DEFAULT 24,
  min_data integer NOT NULL DEFAULT 0,
  severity text NOT NULL,
  channels text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE alerts (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  fingerprint text NOT NULL,
  rule_id text,
  category text NOT NULL CHECK (category IN ('data','connection','spend','performance','content','capacity')),
  severity text NOT NULL CHECK (severity IN ('P1','P2','P3')),
  title text NOT NULL,
  summary text NOT NULL,
  entity_id text,
  account_id text,
  brand_id text,
  state text NOT NULL CHECK (state IN ('open','acknowledged','investigating','resolved','snoozed')),
  assignee_id text REFERENCES users(id),
  count integer NOT NULL DEFAULT 1,
  first_seen timestamptz NOT NULL,
  last_seen timestamptz NOT NULL,
  snoozed_until timestamptz,
  resolution_reason text,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  diagnosis jsonb NOT NULL DEFAULT '{}'::jsonb,
  caused_by_alert_id text,
  timeline jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX alerts_open_fingerprint ON alerts (tenant_id, fingerprint) WHERE state <> 'resolved';

CREATE TABLE automation_policies (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  policy_version integer NOT NULL,
  autonomy text NOT NULL CHECK (autonomy IN ('observation','recommend','bounded','portfolio')),
  scope jsonb NOT NULL,
  allowed_actions text[] NOT NULL,
  limits jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','shadow','awaiting_approval','active','retired')),
  created_by text REFERENCES users(id),
  approved_by text REFERENCES users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, policy_version)
);

CREATE TABLE recommendations (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL,
  title text NOT NULL,
  target_id text NOT NULL,
  account_id text NOT NULL,
  provider text NOT NULL,
  priority text NOT NULL CHECK (priority IN ('high','medium','low')),
  before_json jsonb NOT NULL,
  after_json jsonb NOT NULL,
  payload_hash text NOT NULL,
  expected_config_version integer NOT NULL,
  evidence_snapshot_id text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  policy_version integer NOT NULL,
  risk_level text NOT NULL CHECK (risk_level IN ('low','medium','high')),
  estimated_budget_delta_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL,
  expected_outcome jsonb NOT NULL DEFAULT '{}'::jsonb,
  confidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text NOT NULL,
  evaluation_after_hours integer NOT NULL DEFAULT 72,
  depends_on_sources text[] NOT NULL DEFAULT '{}',
  blocked_reason text,
  state text NOT NULL CHECK (state IN ('draft','evaluated','awaiting_approval','approved','scheduled','executing','verified','rejected','expired','cancelled','failed','partial','blocked')),
  created_by text NOT NULL, -- user id hoặc 'agent:<name>'
  expires_at timestamptz NOT NULL,
  fingerprint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE INDEX recommendations_queue ON recommendations (tenant_id, state, created_at);

CREATE TABLE approvals (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  proposal_type text NOT NULL DEFAULT 'recommendation',
  proposal_id text NOT NULL,
  payload_hash text NOT NULL,
  actor_id text NOT NULL REFERENCES users(id),
  decision text NOT NULL CHECK (decision IN ('approve','reject','request_changes')),
  reason text,
  expires_at timestamptz NOT NULL,
  revoked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Double-click duyệt: chỉ một approval hiệu lực cho mỗi proposal + hash
CREATE UNIQUE INDEX approvals_one_effective ON approvals (tenant_id, proposal_type, proposal_id, payload_hash) WHERE decision = 'approve' AND revoked = false;

CREATE TABLE emergency_state (
  tenant_id text PRIMARY KEY REFERENCES tenants(id),
  automation_frozen boolean NOT NULL DEFAULT false,
  generation integer NOT NULL DEFAULT 1,
  frozen_by text,
  frozen_at timestamptz,
  reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE action_plans (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  proposal_id text,
  kind text NOT NULL,
  title text NOT NULL,
  actor_id text NOT NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN ('human','agent','rule','system')),
  policy_id text,
  policy_version integer,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  approval_id text,
  emergency_generation integer NOT NULL,
  saga boolean NOT NULL DEFAULT false,
  state text NOT NULL CHECK (state IN ('queued','executing','verified','partial','failed','blocked','reconciling','cancelled','pending_review')),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  correlation_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE action_operations (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  plan_id text NOT NULL,
  seq integer NOT NULL,
  target_id text NOT NULL,
  account_id text NOT NULL,
  provider text NOT NULL,
  op_kind text NOT NULL,
  before_json jsonb NOT NULL,
  desired_json jsonb NOT NULL,
  expected_config_version integer,
  request_hash text NOT NULL,
  provider_receipt text,
  provider_request_id text,
  state text NOT NULL CHECK (state IN ('QUEUED','SUBMITTED','RECONCILING','VERIFIED','UNKNOWN','FAILED','BLOCKED','PENDING_REVIEW','MANUAL_REVIEW','CANCELLED')),
  attempts integer NOT NULL DEFAULT 0,
  reconcile_attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  error_code text,
  error_message text,
  lease_owner text,
  lease_until timestamptz,
  fencing_token integer NOT NULL DEFAULT 0,
  submitted_at timestamptz,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, plan_id, seq),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES action_plans(tenant_id, id)
);
CREATE INDEX action_operations_queue ON action_operations (state, next_attempt_at);

CREATE TABLE budget_envelopes (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  scope jsonb NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  ceiling_minor bigint NOT NULL CHECK (ceiling_minor >= 0),
  actual_spend_minor bigint NOT NULL DEFAULT 0,
  committed_forecast_minor bigint NOT NULL DEFAULT 0,
  reserved_minor bigint NOT NULL DEFAULT 0 CHECK (reserved_minor >= 0),
  safety_buffer_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL,
  forecast_reliable boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE budget_reservations (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  envelope_id text NOT NULL,
  action_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  lease_until timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('held','committed','released','reconciling')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, action_id),
  FOREIGN KEY (tenant_id, envelope_id) REFERENCES budget_envelopes(tenant_id, id)
);

CREATE TABLE automation_rules (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  policy_id text,
  name text NOT NULL,
  condition_dsl jsonb NOT NULL,
  action_template jsonb NOT NULL,
  targets text[] NOT NULL DEFAULT '{}',
  cooldown_hours integer NOT NULL CHECK (cooldown_hours > 0),
  mode text NOT NULL CHECK (mode IN ('shadow','canary','active','disabled','blocked')),
  blocked_reason text,
  last_evaluated_at timestamptz,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE rule_runs (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  rule_id text NOT NULL,
  target_id text NOT NULL,
  mode text NOT NULL,
  result text NOT NULL CHECK (result IN ('would_act','not_triggered','blocked','acted')),
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  action_plan_id text,
  emergency_generation integer,
  occurred_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, rule_id) REFERENCES automation_rules(tenant_id, id)
);

CREATE TABLE allocation_scenarios (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  plan_id text,
  envelope_id text,
  name text NOT NULL,
  scenario_version integer NOT NULL DEFAULT 1,
  vector jsonb NOT NULL, -- {meta: "minor", ...}
  constraints jsonb NOT NULL,
  assumptions jsonb NOT NULL,
  forecast_interval jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','evaluated','awaiting_approval','approved','executing','partial','verified','rejected','superseded')),
  action_plan_id text,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE assets (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  storage_key text NOT NULL,
  mime text NOT NULL,
  width integer,
  height integer,
  duration_s numeric,
  checksum text NOT NULL,
  license_scope text NOT NULL,
  owner text NOT NULL,
  expires_at date,
  scan_state text NOT NULL DEFAULT 'clean' CHECK (scan_state IN ('pending','clean','rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE creatives (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  product_id text,
  brand_id text,
  name text NOT NULL,
  current_version integer NOT NULL DEFAULT 1,
  approved_version integer,
  status text NOT NULL CHECK (status IN ('draft','in_review','approved','rejected','archived')),
  format text NOT NULL,
  hook_tag text,
  message_tag text,
  tags text[] NOT NULL DEFAULT '{}',
  thumbnail_style jsonb NOT NULL DEFAULT '{}'::jsonb,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE creative_versions (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  creative_id text NOT NULL,
  version_no integer NOT NULL,
  content jsonb NOT NULL, -- headline, body, cta, landing_url, platform overrides
  asset_ids text[] NOT NULL DEFAULT '{}',
  claim_ids text[] NOT NULL DEFAULT '{}',
  offer_id text,
  content_hash text NOT NULL,
  approval_hash text,
  approved_by text REFERENCES users(id),
  approved_at timestamptz,
  state text NOT NULL CHECK (state IN ('draft','in_review','approved','rejected')),
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, creative_id, version_no),
  FOREIGN KEY (tenant_id, creative_id) REFERENCES creatives(tenant_id, id)
);

CREATE TABLE creative_briefs (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  product_id text,
  audience text,
  objective text,
  pain_point text,
  offer_id text,
  evidence_claim_ids text[] NOT NULL DEFAULT '{}',
  placement text,
  format text,
  ideas jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE campaign_drafts (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  account_id text,
  goal_plan_id text,
  name text NOT NULL,
  step text NOT NULL CHECK (step IN ('goal','account','budget_schedule','audience_or_signals','creative_tracking','review')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL CHECK (status IN ('draft','validated','awaiting_approval','publishing','published_pending_review','published','failed')),
  action_plan_id text,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE experiments (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  hypothesis text NOT NULL,
  primary_metric text NOT NULL,
  guardrails jsonb NOT NULL DEFAULT '[]'::jsonb,
  design jsonb NOT NULL,
  stopping_rule text NOT NULL,
  randomization_unit text NOT NULL,
  scope_target_ids text[] NOT NULL DEFAULT '{}',
  variants jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','running','contaminated','inconclusive','concluded','stopped')),
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz,
  ended_at timestamptz,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE learning_records (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  action_plan_id text,
  experiment_id text,
  context text NOT NULL,
  hypothesis text,
  before_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  after_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome text,
  confounders text[] NOT NULL DEFAULT '{}',
  scope text NOT NULL,
  evaluation_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE lessons (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  record_ids text[] NOT NULL DEFAULT '{}',
  statement text NOT NULL,
  scope text NOT NULL,
  state text NOT NULL CHECK (state IN ('candidate','reviewed','validated','active','retired')),
  reviewer_id text REFERENCES users(id),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE assistant_threads (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  user_id text NOT NULL REFERENCES users(id),
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE assistant_messages (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  thread_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, thread_id) REFERENCES assistant_threads(tenant_id, id)
);

CREATE TABLE ai_runs (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  task_type text NOT NULL,
  model_id text NOT NULL,
  prompt_version text NOT NULL,
  tool_schema_version text NOT NULL,
  tool_calls jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  cost_micros bigint NOT NULL DEFAULT 0,
  state text NOT NULL,
  validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE report_jobs (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  scope jsonb NOT NULL,
  format text NOT NULL CHECK (format IN ('csv','html','json')),
  snapshot_id text,
  requester_id text NOT NULL REFERENCES users(id),
  schedule text,
  include_pii boolean NOT NULL DEFAULT false,
  state text NOT NULL CHECK (state IN ('queued','running','ready','failed')),
  storage_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

-- Append-only: không UPDATE/DELETE (trigger chặn)
CREATE TABLE audit_events (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  actor text NOT NULL,
  actor_name text,
  action text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  before_hash text,
  after_hash text,
  summary text NOT NULL,
  correlation_id text NOT NULL,
  request_id text,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX audit_events_lookup ON audit_events (tenant_id, occurred_at DESC);
CREATE INDEX audit_events_corr ON audit_events (tenant_id, correlation_id);

CREATE FUNCTION audit_events_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_events là append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();

-- Transactional outbox: ghi cùng transaction với nghiệp vụ
CREATE TABLE outbox_events (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  topic text NOT NULL,
  aggregate_id text NOT NULL,
  payload_version integer NOT NULL DEFAULT 1,
  payload jsonb NOT NULL,
  correlation_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  published_at timestamptz
);
CREATE INDEX outbox_unpublished ON outbox_events (published_at) WHERE published_at IS NULL;

CREATE TABLE processed_events (
  consumer text NOT NULL,
  event_id text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);

-- Hàng đợi tác vụ trên Postgres (thay Redis ở bản đầu, xem docs/decisions.md)
CREATE TABLE jobs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  queue text NOT NULL,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  payload_version integer NOT NULL DEFAULT 1,
  idempotency_key text NOT NULL,
  correlation_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('queued','running','done','failed','dead')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  run_after timestamptz NOT NULL DEFAULT now(),
  lease_owner text,
  lease_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (queue, idempotency_key)
);
CREATE INDEX jobs_ready ON jobs (queue, state, run_after);

CREATE TABLE idempotency_keys (
  tenant_id text NOT NULL REFERENCES tenants(id),
  key text NOT NULL,
  route text NOT NULL,
  request_hash text NOT NULL,
  status_code integer,
  response jsonb,
  completed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);

-- Trạng thái "phía nền tảng" của demo adapter (mô phỏng, không phải dữ liệu nghiệp vụ)
CREATE TABLE demo_platform_state (
  provider text NOT NULL,
  external_id text NOT NULL,
  state jsonb NOT NULL,
  faults jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, external_id)
);

CREATE TABLE storage_objects (
  key text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  mime text NOT NULL,
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE knowledge_chunks (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL,
  product_id text,
  text text NOT NULL,
  valid_until date,
  tokens text[] NOT NULL DEFAULT '{}',
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);
