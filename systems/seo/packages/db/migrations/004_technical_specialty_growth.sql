-- TAKI SEO AGENT OS · migration 004 · kỹ thuật, chuyên ngành, thứ hạng, AI visibility, thử nghiệm, báo cáo

CREATE TABLE crawl_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('dry_run','execute')),
  fetcher text NOT NULL CHECK (fetcher IN ('fixture','http')),
  seeds text[] NOT NULL,
  allowed_hosts text[] NOT NULL,
  excluded_paths text[] NOT NULL DEFAULT ARRAY[]::text[],
  max_urls int NOT NULL,
  max_depth int NOT NULL DEFAULT 5,
  requests_per_second numeric NOT NULL,
  render_budget int NOT NULL DEFAULT 0,
  byte_budget bigint NOT NULL DEFAULT 52428800,
  time_budget_s int NOT NULL DEFAULT 900,
  state text NOT NULL CHECK (state IN ('planned','running','pausing','paused','completed','cancelled','failed')),
  partial boolean NOT NULL DEFAULT false,
  urls_discovered int NOT NULL DEFAULT 0,
  urls_fetched int NOT NULL DEFAULT 0,
  urls_blocked int NOT NULL DEFAULT 0,
  bytes_fetched bigint NOT NULL DEFAULT 0,
  issues_found int NOT NULL DEFAULT 0,
  frontier jsonb NOT NULL DEFAULT '[]'::jsonb,
  job_id text,
  created_by text NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);

CREATE TABLE crawl_observations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  crawl_run_id text NOT NULL,
  url text NOT NULL,
  depth int NOT NULL,
  status int,
  blocked_reason text,
  redirect_chain jsonb NOT NULL DEFAULT '[]'::jsonb,
  headers jsonb NOT NULL DEFAULT '{}'::jsonb,
  timing_ms int,
  bytes int,
  content_hash text,
  title text,
  h1 text,
  meta_robots text,
  canonical text,
  hreflang jsonb NOT NULL DEFAULT '[]'::jsonb,
  links jsonb NOT NULL DEFAULT '[]'::jsonb,
  structured_data jsonb NOT NULL DEFAULT '[]'::jsonb,
  word_count int,
  injection_flags text[] NOT NULL DEFAULT ARRAY[]::text[],
  fetched_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, crawl_run_id) REFERENCES crawl_runs (tenant_id, id)
);

CREATE TABLE technical_issues (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  crawl_run_id text,
  url_id text,
  url text,
  category text NOT NULL CHECK (category IN ('status','redirect','canonical','robots','title','content_duplicate','internal_links','structured_data','image','hreflang','render','performance','sitemap','index')),
  issue_type text NOT NULL,
  title text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('critical','high','medium','low','info')),
  scope_count int NOT NULL DEFAULT 1,
  confidence text NOT NULL CHECK (confidence IN ('high','medium','low')),
  fingerprint text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  remediation text NOT NULL,
  verify_method text NOT NULL,
  status text NOT NULL CHECK (status IN ('open','in_progress','resolved','reopened','accepted_risk')),
  observed_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolution_proof jsonb,
  UNIQUE (tenant_id, site_id, fingerprint)
);

CREATE TABLE index_observations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  url text NOT NULL,
  method text NOT NULL CHECK (method IN ('url_inspection_api','manual_import','sitemap_report','log_analysis')),
  coverage_state text NOT NULL,
  indexing_state text,
  google_canonical text,
  user_canonical text,
  last_crawl_time timestamptz,
  robots_txt_state text,
  page_fetch_state text,
  inspected_at timestamptz NOT NULL,
  raw_ref text
);

CREATE TABLE sitemaps (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  url text NOT NULL,
  kind text NOT NULL DEFAULT 'urlset' CHECK (kind IN ('index','urlset')),
  url_count int NOT NULL DEFAULT 0,
  last_generated_at timestamptz,
  last_submitted_at timestamptz,
  errors int NOT NULL DEFAULT 0,
  warnings int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'ok'
);

CREATE TABLE index_submissions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  method text NOT NULL CHECK (method IN ('sitemap_ping','gsc_sitemap_submit','indexnow','indexing_api')),
  urls text[] NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','received','rejected','error','not_eligible')),
  response_code int,
  note text NOT NULL,
  submitted_by text NOT NULL,
  submitted_at timestamptz NOT NULL
);

CREATE TABLE performance_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  url text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('url','origin','template')),
  template text,
  device text NOT NULL CHECK (device IN ('mobile','desktop')),
  kind text NOT NULL CHECK (kind IN ('lab','field')),
  source text NOT NULL,
  lcp_ms int,
  inp_ms int,
  cls numeric,
  ttfb_ms int,
  perf_score int,
  field_window text,
  sample_available boolean NOT NULL DEFAULT true,
  threshold_version text NOT NULL DEFAULT 'cwv_2024',
  environment text,
  measured_at timestamptz NOT NULL
);

CREATE TABLE link_proposals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  source_url text NOT NULL,
  source_content_id text,
  source_revision_id text,
  block_id text,
  paragraph_before text NOT NULL,
  paragraph_after text NOT NULL,
  anchor text NOT NULL,
  target_url text NOT NULL,
  target_indexable boolean NOT NULL,
  relevance numeric NOT NULL,
  reason text NOT NULL,
  status text NOT NULL CHECK (status IN ('proposed','approved','rejected','applied','verified','stale')),
  batch_id text,
  changeset_id text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE schema_drafts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  url text NOT NULL,
  schema_type text NOT NULL,
  json_ld text NOT NULL,
  visible_facts jsonb NOT NULL,
  syntax jsonb,
  semantic jsonb,
  eligibility jsonb,
  status text NOT NULL CHECK (status IN ('draft','valid','invalid','approved','applied')),
  template_version text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE migration_plans (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('redirect_batch','domain_move','url_restructure','https','cms_change')),
  status text NOT NULL CHECK (status IN ('draft','validated','approved','staging','rolling_out','completed','rolled_back')),
  backup_ref text,
  staging_url text,
  owner_user_id text,
  scheduled_at timestamptz,
  validation jsonb,
  rollout jsonb,
  risk text NOT NULL DEFAULT 'high',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE redirect_rules (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  plan_id text NOT NULL,
  source text NOT NULL,
  target text NOT NULL,
  status_code int NOT NULL DEFAULT 301 CHECK (status_code IN (301,302,307,308,410)),
  traffic_28d int,
  backlinks int,
  check_status text NOT NULL DEFAULT 'unchecked' CHECK (check_status IN ('unchecked','ok','loop','chain','conflict','target_error')),
  check_detail text,
  FOREIGN KEY (tenant_id, plan_id) REFERENCES migration_plans (tenant_id, id)
);

CREATE TABLE locale_pairs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  group_key text NOT NULL,
  locale text NOT NULL,
  url text NOT NULL,
  http_status int,
  canonical text,
  alternates jsonb NOT NULL DEFAULT '[]'::jsonb,
  translation_status text NOT NULL CHECK (translation_status IN ('source','machine_draft','in_review','approved','outdated')),
  reviewer_user_id text,
  glossary_ok boolean,
  currency_ok boolean,
  cta_localized boolean,
  updated_at timestamptz NOT NULL
);

CREATE TABLE product_snapshots (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  sku text NOT NULL,
  name text NOT NULL,
  url text NOT NULL,
  category text NOT NULL,
  price_minor bigint,
  sale_price_minor bigint,
  currency text NOT NULL,
  availability text NOT NULL CHECK (availability IN ('in_stock','out_of_stock','preorder','discontinued','unknown')),
  variants int NOT NULL DEFAULT 1,
  has_image boolean NOT NULL,
  unique_content boolean NOT NULL,
  missing_specs text[] NOT NULL DEFAULT ARRAY[]::text[],
  feed_source text NOT NULL,
  source_updated_at timestamptz NOT NULL,
  template_version text NOT NULL
);

CREATE TABLE template_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  template text NOT NULL,
  version text NOT NULL,
  description text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','canary','rolled_out','rolled_back')),
  canary_urls int NOT NULL DEFAULT 0,
  quality_gates jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL
);

CREATE TABLE branches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  name text NOT NULL,
  address text NOT NULL,
  phone text NOT NULL,
  hours text NOT NULL,
  category text NOT NULL,
  service_area text,
  lat numeric,
  lng numeric,
  location_page_url text,
  source_of_truth text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  profile_capability text NOT NULL DEFAULT 'unknown' CHECK (profile_capability IN ('supported','unsupported','unknown','degraded')),
  nap_consistency text NOT NULL DEFAULT 'unknown' CHECK (nap_consistency IN ('consistent','mismatch','unknown')),
  nap_mismatches jsonb NOT NULL DEFAULT '[]'::jsonb,
  rating numeric,
  review_count int,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE local_snapshots (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  branch_id text NOT NULL,
  query text NOT NULL,
  grid_point text NOT NULL,
  lat numeric NOT NULL,
  lng numeric NOT NULL,
  position int,
  status text NOT NULL CHECK (status IN ('found','outside_top_n','error')),
  provider text NOT NULL,
  captured_at timestamptz NOT NULL
);

CREATE TABLE review_reply_drafts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  branch_id text NOT NULL,
  review_excerpt text NOT NULL,
  rating int NOT NULL,
  draft text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','approved','sent_manually','discarded')),
  created_by text NOT NULL,
  approved_by text,
  created_at timestamptz NOT NULL
);

CREATE TABLE backlink_observations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  source_url text NOT NULL,
  source_domain text NOT NULL,
  target_url text NOT NULL,
  anchor text,
  rel text NOT NULL DEFAULT 'follow',
  provider text NOT NULL,
  provider_authority numeric,
  license text NOT NULL,
  first_seen date NOT NULL,
  last_seen date NOT NULL,
  state text NOT NULL CHECK (state IN ('live','new','lost_unverified','lost_verified','recovered')),
  recrawl_status text,
  recrawled_at timestamptz
);

CREATE TABLE pr_opportunities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  title text NOT NULL,
  target_publication text NOT NULL,
  asset_ref text,
  rationale text NOT NULL,
  outreach_draft text,
  status text NOT NULL CHECK (status IN ('idea','draft','approved','sent_manually','won','lost')),
  owner_user_id text,
  created_at timestamptz NOT NULL
);

CREATE TABLE rank_tracks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  keyword_id text NOT NULL,
  engine text NOT NULL,
  locale text NOT NULL,
  geo text NOT NULL,
  device text NOT NULL,
  top_n int NOT NULL DEFAULT 100,
  frequency text NOT NULL DEFAULT 'weekly',
  provider text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, keyword_id, engine, locale, geo, device)
);

CREATE TABLE rank_observations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  track_id text NOT NULL,
  observed_on date NOT NULL,
  position int,
  url text,
  serp_features text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL CHECK (status IN ('found','outside_top_n','error','not_checked')),
  error text,
  provider text NOT NULL,
  captured_at timestamptz NOT NULL
);

CREATE TABLE prompt_sets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  name text NOT NULL,
  version text NOT NULL,
  locale text NOT NULL,
  geography text,
  purpose text NOT NULL,
  locked boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE prompt_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  prompt_set_id text NOT NULL,
  stage text NOT NULL CHECK (stage IN ('discovery','comparison','purchase','support')),
  exact_prompt text NOT NULL,
  FOREIGN KEY (tenant_id, prompt_set_id) REFERENCES prompt_sets (tenant_id, id)
);

CREATE TABLE visibility_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  prompt_set_id text NOT NULL,
  prompt_set_version text NOT NULL,
  surface text NOT NULL CHECK (surface IN ('first_party_report','model_api','consumer_ui','serp_provider')),
  provider text NOT NULL,
  model text,
  collection_method text NOT NULL,
  method_version text NOT NULL,
  locale text NOT NULL,
  geography text,
  repetitions int NOT NULL,
  requested int NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','completed','failed','partial')),
  budget_reservation_id text,
  started_at timestamptz,
  finished_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE ai_responses (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  prompt_item_id text NOT NULL,
  repetition int NOT NULL,
  status text NOT NULL CHECK (status IN ('ok','error','skipped','unsupported')),
  error text,
  response_excerpt text,
  brand_mentioned boolean NOT NULL DEFAULT false,
  site_cited boolean NOT NULL DEFAULT false,
  collected_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, run_id) REFERENCES visibility_runs (tenant_id, id)
);

CREATE TABLE citation_observations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  response_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('citation','mention')),
  url text,
  domain text,
  name text,
  position int,
  is_own boolean NOT NULL DEFAULT false
);

CREATE TABLE experiments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  name text NOT NULL,
  hypothesis text NOT NULL,
  primary_metric text NOT NULL,
  guardrail_metrics text[] NOT NULL DEFAULT ARRAY[]::text[],
  unit_type text NOT NULL CHECK (unit_type IN ('page','template','url_group','site_phase')),
  assignment text NOT NULL,
  exclusions text,
  baseline_snapshot_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  analysis_plan text NOT NULL,
  stopping_criteria text,
  min_units int NOT NULL DEFAULT 5,
  observation_days int NOT NULL,
  cooldown_days int NOT NULL DEFAULT 14,
  confounders text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL CHECK (status IN ('draft','approved','running','evaluating','concluded','stopped')),
  started_on date,
  ended_on date,
  result jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE experiment_units (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  experiment_id text NOT NULL,
  arm text NOT NULL CHECK (arm IN ('treatment','comparison')),
  url text NOT NULL,
  baseline_value numeric,
  current_value numeric,
  FOREIGN KEY (tenant_id, experiment_id) REFERENCES experiments (tenant_id, id)
);

CREATE TABLE lessons (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text,
  scope jsonb NOT NULL,
  title text NOT NULL,
  statement text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_type text NOT NULL CHECK (source_type IN ('experiment','qa_outcome','incident','expert')),
  source_id text,
  confidence text NOT NULL CHECK (confidence IN ('high','medium','low')),
  applicability text NOT NULL,
  state text NOT NULL CHECK (state IN ('candidate','reviewed','approved','active','expired','revoked')),
  proposed_by text NOT NULL,
  proposed_by_type text NOT NULL DEFAULT 'agent' CHECK (proposed_by_type IN ('user','agent')),
  reviewed_by text,
  approved_by text,
  expires_at date,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE annotations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text,
  date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('release','algorithm_update','tracking_change','outage','campaign','migration','other')),
  title text NOT NULL,
  created_by text NOT NULL
);

CREATE TABLE report_definitions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  name text NOT NULL,
  metric_scope jsonb NOT NULL,
  recipients text[] NOT NULL DEFAULT ARRAY[]::text[],
  recipients_approved_by text,
  schedule_cron text,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  status text NOT NULL CHECK (status IN ('draft','active','paused')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE report_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  definition_id text,
  kind text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','ready','failed')),
  content jsonb,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  storage_ref text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  finished_at timestamptz
);

CREATE TABLE assistant_queries (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  user_id text NOT NULL,
  question text NOT NULL,
  answer jsonb,
  status text NOT NULL CHECK (status IN ('answered','abstained','failed')),
  created_at timestamptz NOT NULL
);
