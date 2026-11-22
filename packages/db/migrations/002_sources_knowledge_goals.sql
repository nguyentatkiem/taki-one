-- TAKI SEO AGENT OS · migration 002 · kết nối, ingestion, chỉ số, CRM, tri thức, mục tiêu

CREATE TABLE connections (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text,
  provider text NOT NULL CHECK (provider IN ('gsc','gsc_bigquery','ga4','crm','wordpress','shopify','webflow','serp_provider','keyword_provider','backlink_provider','crux','pagespeed','indexnow','bing_wmt','ai_visibility','local_profile','catalog_feed')),
  label text NOT NULL,
  mode text NOT NULL DEFAULT 'demo' CHECK (mode IN ('demo','live')),
  account_ref text,
  status text NOT NULL CHECK (status IN ('connected','expired','error','not_connected','revoked','pending_auth')),
  secret_ref text,
  scopes text[] NOT NULL DEFAULT ARRAY[]::text[],
  api_version text,
  last_sync_at timestamptz,
  data_through date,
  expected_lag_days int NOT NULL DEFAULT 2,
  completeness text NOT NULL DEFAULT 'unknown' CHECK (completeness IN ('complete','partial','incomplete','unknown')),
  last_error text,
  limitations text[] NOT NULL DEFAULT ARRAY[]::text[],
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id)
);

CREATE TABLE capability_checks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  capability text NOT NULL,
  status text NOT NULL CHECK (status IN ('supported','unsupported','unknown','degraded')),
  account_scope text,
  api_version text,
  documentation_ref text,
  test_result text,
  note text,
  checked_at timestamptz,
  UNIQUE (tenant_id, connection_id, capability),
  FOREIGN KEY (tenant_id, connection_id) REFERENCES connections (tenant_id, id)
);

CREATE TABLE oauth_states (
  state text PRIMARY KEY,
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  connection_id text NOT NULL,
  provider text NOT NULL,
  code_challenge text,
  redirect_uri text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE TABLE sync_jobs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  source text NOT NULL,
  partition_key text NOT NULL,
  window_start date,
  window_end date,
  state text NOT NULL CHECK (state IN ('queued','running','succeeded','failed','needs_reauth','rate_limited','quarantined')),
  watermark text,
  checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
  row_count int,
  checksum text,
  data_through date,
  error text,
  retry_after timestamptz,
  job_id text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL
);

CREATE TABLE source_partitions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  source text NOT NULL,
  partition_key text NOT NULL,
  revision int NOT NULL,
  row_count int NOT NULL,
  checksum text NOT NULL,
  schema_hash text NOT NULL,
  state text NOT NULL CHECK (state IN ('active','quarantined','superseded')),
  data_through date,
  note text,
  ingested_at timestamptz NOT NULL,
  UNIQUE (tenant_id, connection_id, partition_key, revision)
);

CREATE TABLE raw_objects (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text,
  kind text NOT NULL,
  storage_ref text NOT NULL,
  response_hash text NOT NULL,
  request_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  bytes int NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE data_quality_checks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  check_type text NOT NULL CHECK (check_type IN ('duplicate_key','missing_partition','negative_count','property_mismatch','zero_spike','missing_currency','unrecognized_source','schema_drift','late_data','overlap_property')),
  status text NOT NULL CHECK (status IN ('pass','warn','fail')),
  detail text NOT NULL,
  observed_at timestamptz NOT NULL
);

-- GSC: grain tenant/site/property/date/search_type/aggregation_type/dimensions/source_revision.
-- Một partition không trộn property aggregate với query-page aggregate.
CREATE TABLE gsc_facts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  property_id text NOT NULL,
  property_type text NOT NULL CHECK (property_type IN ('domain','url_prefix')),
  date date NOT NULL,
  search_type text NOT NULL DEFAULT 'web',
  aggregation_type text NOT NULL CHECK (aggregation_type IN ('property','page','query','query_page')),
  query text,
  page text,
  country text,
  device text,
  clicks int NOT NULL CHECK (clicks >= 0),
  impressions int NOT NULL CHECK (impressions >= 0),
  position_sum numeric,
  source_revision int NOT NULL DEFAULT 1,
  partition_id text,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);
CREATE INDEX gsc_facts_idx ON gsc_facts (tenant_id, site_id, aggregation_type, date);

CREATE TABLE ga4_facts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  property_id text NOT NULL,
  date date NOT NULL,
  channel_group text NOT NULL,
  landing_page text,
  sessions int NOT NULL CHECK (sessions >= 0),
  engaged_sessions int NOT NULL DEFAULT 0,
  key_events int NOT NULL DEFAULT 0,
  definition_version text NOT NULL DEFAULT 'ga4_channel_v1',
  report_spec_hash text NOT NULL,
  sampling jsonb,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);
CREATE INDEX ga4_facts_idx ON ga4_facts (tenant_id, site_id, date);

CREATE TABLE metric_snapshots (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text,
  kind text NOT NULL,
  period_start date,
  period_end date,
  data_through date,
  freshness text NOT NULL,
  completeness text NOT NULL,
  scope_hash text NOT NULL,
  definition_version text NOT NULL,
  payload jsonb NOT NULL,
  evidence_hash text NOT NULL,
  superseded_by text,
  created_at timestamptz NOT NULL
);

CREATE TABLE crm_leads (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text,
  external_id text NOT NULL,
  created_date date NOT NULL,
  cohort_month text NOT NULL,
  source_channel text NOT NULL,
  landing_page text,
  status text NOT NULL CHECK (status IN ('new','valid','qualified','disqualified','duplicate','spam')),
  email_hash text,
  consent boolean NOT NULL DEFAULT false,
  revision int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, project_id, external_id, revision)
);

CREATE TABLE crm_orders (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  external_id text NOT NULL,
  lead_external_id text,
  customer_external_id text NOT NULL,
  order_date date NOT NULL,
  currency text NOT NULL,
  gross_minor bigint NOT NULL CHECK (gross_minor >= 0),
  discount_minor bigint NOT NULL DEFAULT 0,
  refunded_minor bigint NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('confirmed','cancelled','refunded','partially_refunded')),
  is_new_customer boolean NOT NULL,
  revision int NOT NULL DEFAULT 1,
  is_current boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, project_id, external_id, revision)
);

CREATE TABLE identity_links (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  lead_external_id text NOT NULL,
  session_key text,
  landing_page text,
  match_method text NOT NULL CHECK (match_method IN ('form_landing_page','utm','click_id','crm_source_field','none')),
  confidence text NOT NULL CHECK (confidence IN ('high','medium','low')),
  created_at timestamptz NOT NULL
);

CREATE TABLE attribution_credits (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  order_external_id text NOT NULL,
  model_version text NOT NULL,
  touch_id text NOT NULL,
  channel text NOT NULL,
  landing_page text,
  credit numeric NOT NULL CHECK (credit >= 0 AND credit <= 1),
  created_at timestamptz NOT NULL
);

CREATE TABLE seo_costs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  period_month text NOT NULL,
  category text NOT NULL CHECK (category IN ('content','personnel','tools','llm','serp','crawl','agency','other')),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  currency text NOT NULL,
  allocation_basis text NOT NULL,
  note text
);

-- Tri thức: nguồn có owner, quyền dùng, hiệu lực, checksum; chunk giữ locator; claim registry.
CREATE TABLE source_documents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('product_doc','price_list','policy','case_study','expert_qa','faq','sales_script','glossary','brand_guide','research','web_page','other')),
  owner_user_id text,
  rights text NOT NULL CHECK (rights IN ('public','internal_only','licensed','restricted')),
  locale text NOT NULL DEFAULT 'vi-VN',
  effective_from date,
  effective_until date,
  review_due date,
  checksum text NOT NULL,
  trust_level text NOT NULL CHECK (trust_level IN ('official','expert_verified','unverified','third_party')),
  state text NOT NULL CHECK (state IN ('imported','parsed','reviewed','active','superseded','revoked')),
  revision int NOT NULL DEFAULT 1,
  revoked_reason text,
  storage_ref text,
  injection_flags text[] NOT NULL DEFAULT ARRAY[]::text[],
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id)
);

CREATE TABLE source_chunks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  document_id text NOT NULL,
  revision int NOT NULL,
  locator text NOT NULL,
  text text NOT NULL,
  effective boolean NOT NULL DEFAULT true,
  terms text[] NOT NULL DEFAULT ARRAY[]::text[],
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES source_documents (tenant_id, id)
);

CREATE TABLE claims (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  assertion text NOT NULL,
  category text NOT NULL,
  importance text NOT NULL CHECK (importance IN ('high','normal')),
  status text NOT NULL CHECK (status IN ('draft','needs_evidence','verified','disputed','expired','revoked')),
  reviewer_user_id text,
  reviewed_at timestamptz,
  valid_until date,
  created_by text NOT NULL,
  created_by_type text NOT NULL DEFAULT 'user' CHECK (created_by_type IN ('user','agent')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id)
);

CREATE TABLE claim_evidence (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  claim_id text NOT NULL,
  document_id text NOT NULL,
  chunk_id text,
  locator text NOT NULL,
  source_revision int NOT NULL,
  added_by text NOT NULL,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, claim_id) REFERENCES claims (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES source_documents (tenant_id, id)
);

CREATE TABLE knowledge_conflicts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  document_ids text[] NOT NULL,
  claim_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL CHECK (status IN ('open','resolved','accepted')),
  owner_user_id text,
  resolution text,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz
);

-- Bộ câu hỏi DNA ngành/doanh nghiệp (docs/03 mục 5) và bộ đánh giá hiểu ngành.
CREATE TABLE knowledge_answers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  question_no int NOT NULL,
  section text NOT NULL,
  question text NOT NULL,
  answer text,
  source_document_id text,
  owner_user_id text,
  confirmation text NOT NULL DEFAULT 'missing' CHECK (confirmation IN ('missing','draft','confirmed','needs_expert')),
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, project_id, question_no)
);

CREATE TABLE industry_eval_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('knowledge','intent_url','claim','prompt_injection','unauthorized_mutation')),
  question text NOT NULL,
  expected text NOT NULL,
  approved_by text,
  last_result text CHECK (last_result IN ('pass','fail','abstain_ok','not_run')),
  last_run_at timestamptz
);

CREATE TABLE goals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  metric_key text NOT NULL,
  label text NOT NULL,
  unit text NOT NULL,
  baseline numeric,
  target numeric NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  assumptions jsonb NOT NULL DEFAULT '[]'::jsonb,
  dependencies jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL CHECK (status IN ('draft','pending_approval','approved','superseded')),
  created_by text NOT NULL,
  approved_by text,
  approved_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE goal_revisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  goal_id text NOT NULL,
  version int NOT NULL,
  snapshot jsonb NOT NULL,
  author_id text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE capacity_plans (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  month text NOT NULL,
  role text NOT NULL CHECK (role IN ('writer','editor','expert','technical','developer','publisher')),
  hours_capacity int NOT NULL CHECK (hours_capacity >= 0),
  note text,
  UNIQUE (tenant_id, project_id, month, role)
);
