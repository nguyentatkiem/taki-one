-- TAKI SEO AGENT OS · migration 003 · URL, nghiên cứu, kế hoạch, nội dung, media, xuất bản

CREATE TABLE site_urls (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  raw_url text NOT NULL,
  normalized_url text NOT NULL,
  path text NOT NULL,
  fetched_url text,
  http_status int,
  declared_canonical text,
  google_canonical text,
  indexability text NOT NULL DEFAULT 'unknown' CHECK (indexability IN ('indexable','noindex','blocked_robots','redirect','error','unknown')),
  index_state text NOT NULL DEFAULT 'unknown' CHECK (index_state IN ('indexed','not_indexed','excluded','unknown')),
  inspected_at timestamptz,
  page_type text NOT NULL DEFAULT 'article',
  locale text,
  template text,
  title text,
  h1 text,
  meta_description text,
  word_count int,
  content_id text,
  primary_cluster_id text,
  in_sitemap boolean NOT NULL DEFAULT false,
  inlinks int,
  outlinks int,
  clicks_28d int,
  impressions_28d int,
  lineage_from_url_id text,
  url_policy_version text NOT NULL DEFAULT 'urlpol_v1',
  last_crawled_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, site_id, normalized_url),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);

CREATE TABLE keywords (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  locale text NOT NULL,
  text text NOT NULL,
  normalized_text text NOT NULL,
  is_brand boolean NOT NULL DEFAULT false,
  intent text CHECK (intent IN ('informational','commercial','transactional','navigational','mixed')),
  job_to_be_done text,
  volume_point int,
  volume_low int,
  volume_high int,
  volume_source text,
  volume_period text,
  volume_geo text,
  difficulty numeric,
  difficulty_source text,
  business_fit numeric CHECK (business_fit IS NULL OR (business_fit >= 0 AND business_fit <= 1)),
  current_position numeric,
  mapped_url text,
  cluster_id text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','excluded','review')),
  provenance jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, site_id, locale, normalized_text),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);

CREATE TABLE keyword_clusters (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  locale text NOT NULL,
  name text NOT NULL,
  intent text NOT NULL,
  cluster_version int NOT NULL DEFAULT 1,
  method text NOT NULL,
  confidence text NOT NULL CHECK (confidence IN ('high','medium','low')),
  reason text NOT NULL,
  primary_url text,
  mixed_intent boolean NOT NULL DEFAULT false,
  decision_owner text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','split','merged','archived')),
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE cluster_members (
  tenant_id text NOT NULL,
  cluster_id text NOT NULL,
  keyword_id text NOT NULL,
  reason text NOT NULL,
  confidence text NOT NULL,
  PRIMARY KEY (tenant_id, cluster_id, keyword_id),
  FOREIGN KEY (tenant_id, cluster_id) REFERENCES keyword_clusters (tenant_id, id),
  FOREIGN KEY (tenant_id, keyword_id) REFERENCES keywords (tenant_id, id)
);

CREATE TABLE cluster_previews (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  preview_hash text NOT NULL,
  input jsonb NOT NULL,
  proposal jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  committed_at timestamptz
);

CREATE TABLE topics (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  locale text NOT NULL,
  type text NOT NULL CHECK (type IN ('pillar','supporting','product','persona','entity','question','url','evidence')),
  name text NOT NULL,
  reader_goal text,
  business_goal text,
  intent text,
  cluster_id text,
  primary_url text,
  coverage_state text NOT NULL DEFAULT 'missing' CHECK (coverage_state IN ('missing','planned','drafted','published')),
  quality_state text,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);
-- Một locale/intent chỉ có một primary URL (S10)
CREATE UNIQUE INDEX topics_primary_url_uniq ON topics (tenant_id, site_id, locale, intent, primary_url) WHERE primary_url IS NOT NULL AND type IN ('pillar','supporting');

CREATE TABLE topic_edges (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  from_topic_id text NOT NULL,
  to_topic_id text NOT NULL,
  relation text NOT NULL CHECK (relation IN ('supports','compares','solves','prerequisite','links_to')),
  source text NOT NULL DEFAULT 'user',
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, from_topic_id, to_topic_id, relation),
  FOREIGN KEY (tenant_id, from_topic_id) REFERENCES topics (tenant_id, id),
  FOREIGN KEY (tenant_id, to_topic_id) REFERENCES topics (tenant_id, id)
);

CREATE TABLE competitors (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  domain text NOT NULL,
  name text NOT NULL,
  confirmed_by text,
  note text,
  UNIQUE (tenant_id, project_id, domain)
);

CREATE TABLE serp_snapshots (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  keyword_id text,
  query text NOT NULL,
  engine text NOT NULL,
  locale text NOT NULL,
  geo text NOT NULL,
  device text NOT NULL CHECK (device IN ('desktop','mobile')),
  provider text NOT NULL,
  license text NOT NULL,
  features text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL CHECK (status IN ('ok','error','quota_exceeded')),
  error text,
  captured_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE serp_results (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  snapshot_id text NOT NULL,
  rank int NOT NULL,
  rank_type text NOT NULL CHECK (rank_type IN ('organic','featured','ai_overview_citation','local_pack','video','paa')),
  url text NOT NULL,
  domain text NOT NULL,
  title text,
  is_own boolean NOT NULL DEFAULT false,
  content_type text,
  FOREIGN KEY (tenant_id, snapshot_id) REFERENCES serp_snapshots (tenant_id, id)
);

CREATE TABLE opportunities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  type text NOT NULL CHECK (type IN ('new_content','refresh','technical_fix','internal_links','cannibalization_candidate','ctr_improvement','schema','local','consolidation')),
  title text NOT NULL,
  target_url text,
  cluster_id text,
  keyword_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  factors jsonb NOT NULL,
  score numeric,
  confidence text NOT NULL,
  missing text[] NOT NULL DEFAULT ARRAY[]::text[],
  model_version text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  explanation text NOT NULL,
  effort_hours numeric,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','rejected','planned','done')),
  decided_by text,
  decision_reason text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE work_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('content','refresh','technical','research','links','schema','experiment','measurement','migration')),
  owner_user_id text,
  agent_code text,
  role text NOT NULL CHECK (role IN ('writer','editor','expert','technical','developer','publisher','analyst','strategist')),
  estimate_hours numeric NOT NULL CHECK (estimate_hours >= 0),
  due_date date,
  state text NOT NULL CHECK (state IN ('backlog','planned','in_progress','blocked','done','cancelled')),
  priority int NOT NULL DEFAULT 3,
  sprint text,
  acceptance text,
  outcome_metric text,
  opportunity_id text,
  content_id text,
  blocked_reason text,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE work_dependencies (
  tenant_id text NOT NULL,
  from_id text NOT NULL,
  to_id text NOT NULL,
  PRIMARY KEY (tenant_id, from_id, to_id),
  FOREIGN KEY (tenant_id, from_id) REFERENCES work_items (tenant_id, id),
  FOREIGN KEY (tenant_id, to_id) REFERENCES work_items (tenant_id, id)
);

CREATE TABLE briefs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  title text NOT NULL,
  locale text NOT NULL,
  audience text NOT NULL,
  intent text NOT NULL,
  primary_keyword_id text,
  cluster_id text,
  target_url text,
  unique_value text NOT NULL,
  questions jsonb NOT NULL DEFAULT '[]'::jsonb,
  outline jsonb NOT NULL DEFAULT '[]'::jsonb,
  cta text,
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  internal_links jsonb NOT NULL DEFAULT '[]'::jsonb,
  acceptance jsonb NOT NULL DEFAULT '[]'::jsonb,
  owner_user_id text,
  expert_user_id text,
  status text NOT NULL CHECK (status IN ('draft','in_review','approved','changes_requested','archived')),
  approved_by text,
  approved_at timestamptz,
  approved_hash text,
  revision int NOT NULL DEFAULT 1,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);

CREATE TABLE brief_revisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  brief_id text NOT NULL,
  revision int NOT NULL,
  snapshot jsonb NOT NULL,
  hash text NOT NULL,
  author_id text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, brief_id, revision),
  FOREIGN KEY (tenant_id, brief_id) REFERENCES briefs (tenant_id, id)
);

CREATE TABLE content_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  brief_id text,
  title text NOT NULL,
  slug text NOT NULL,
  locale text NOT NULL,
  target_url text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('article','landing','product','category','location','faq','guide','comparison')),
  state text NOT NULL,
  author_user_id text,
  author_display text,
  reviewer_user_id text,
  expert_user_id text,
  current_revision_id text,
  approved_revision_id text,
  published_revision_id text,
  cms_resource_id text,
  primary_keyword_id text,
  cluster_id text,
  meta_title text,
  meta_description text,
  cta text,
  word_count int,
  quality_score int,
  last_published_at timestamptz,
  last_verified_at timestamptz,
  refresh_reason text,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, site_id, locale, slug),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id),
  FOREIGN KEY (tenant_id, brief_id) REFERENCES briefs (tenant_id, id)
);

-- Revision bất biến (runtime role không UPDATE/DELETE, xem 090).
CREATE TABLE content_revisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  content_id text NOT NULL,
  revision_no int NOT NULL,
  base_revision_id text,
  body jsonb NOT NULL,
  body_hash text NOT NULL,
  title text NOT NULL,
  slug text NOT NULL,
  meta_title text,
  meta_description text,
  author_id text NOT NULL,
  source text NOT NULL CHECK (source IN ('user','ai_patch','import','restore','autosave')),
  rationale text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, content_id, revision_no),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, content_id) REFERENCES content_items (tenant_id, id)
);

CREATE TABLE content_patches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  content_id text NOT NULL,
  block_id text NOT NULL,
  base_revision_id text NOT NULL,
  before_text text NOT NULL,
  after_text text NOT NULL,
  rationale text NOT NULL,
  citations jsonb NOT NULL DEFAULT '[]'::jsonb,
  source text NOT NULL CHECK (source IN ('ai','user')),
  agent_run_id text,
  status text NOT NULL CHECK (status IN ('proposed','accepted','rejected','stale')),
  created_by text NOT NULL,
  decided_by text,
  decided_at timestamptz,
  resulting_revision_id text,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, content_id) REFERENCES content_items (tenant_id, id)
);

CREATE TABLE content_claim_links (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  claim_id text NOT NULL,
  content_id text,
  brief_id text,
  block_id text,
  FOREIGN KEY (tenant_id, claim_id) REFERENCES claims (tenant_id, id)
);

CREATE TABLE review_checks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  content_id text NOT NULL,
  revision_id text NOT NULL,
  gate text NOT NULL,
  label text NOT NULL,
  status text NOT NULL CHECK (status IN ('pass','warn','block')),
  detail text NOT NULL,
  checked_by text NOT NULL,
  checked_at timestamptz NOT NULL
);

CREATE TABLE content_approvals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  content_id text NOT NULL,
  revision_id text NOT NULL,
  body_hash text NOT NULL,
  stage text NOT NULL CHECK (stage IN ('factual','editorial','expert','final')),
  reviewer_user_id text NOT NULL,
  reviewer_role text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approve','request_changes','reject')),
  comment text,
  state text NOT NULL CHECK (state IN ('approved','rejected','invalidated','changes_requested')),
  created_at timestamptz NOT NULL
);

CREATE TABLE assets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text,
  filename text NOT NULL,
  mime_type text NOT NULL,
  bytes int NOT NULL CHECK (bytes > 0),
  width int,
  height int,
  checksum text NOT NULL,
  storage_ref text NOT NULL,
  alt_text text,
  caption text,
  license_type text NOT NULL CHECK (license_type IN ('owned','licensed','stock','user_generated','unknown')),
  license_ref text,
  license_expires date,
  rights_status text NOT NULL CHECK (rights_status IN ('cleared','pending','restricted','expired')),
  scan_status text NOT NULL DEFAULT 'clean' CHECK (scan_status IN ('pending','clean','rejected')),
  uploaded_by text NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE asset_variants (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  asset_id text NOT NULL,
  label text NOT NULL,
  width int NOT NULL,
  height int NOT NULL,
  format text NOT NULL,
  bytes int NOT NULL,
  storage_ref text NOT NULL,
  FOREIGN KEY (tenant_id, asset_id) REFERENCES assets (tenant_id, id)
);

CREATE TABLE asset_usages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  asset_id text NOT NULL,
  content_id text NOT NULL,
  revision_id text,
  block_id text,
  FOREIGN KEY (tenant_id, asset_id) REFERENCES assets (tenant_id, id)
);

CREATE TABLE cms_resources (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  provider text NOT NULL,
  remote_id text NOT NULL,
  remote_url text,
  remote_type text NOT NULL DEFAULT 'post',
  marker text,
  remote_status text,
  remote_revision int,
  current_hash text,
  content_id text,
  last_read_at timestamptz,
  UNIQUE (tenant_id, site_id, remote_id)
);

CREATE TABLE changesets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  operation text NOT NULL,
  title text NOT NULL,
  target_ids jsonb NOT NULL,
  scope_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  content_id text,
  content_revision_id text,
  base_remote_hash text,
  before_snapshot jsonb,
  after_payload jsonb NOT NULL,
  payload_hash text NOT NULL,
  risk text NOT NULL CHECK (risk IN ('low','medium','high','critical')),
  policy_id text,
  policy_version int,
  evidence_snapshot_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  preflight jsonb,
  status text NOT NULL CHECK (status IN ('draft','preflight_failed','ready','awaiting_approval','approved','queued','executing','succeeded','failed','unknown','reconciling','manual_review','cancelled','invalidated')),
  mode text NOT NULL DEFAULT 'execute' CHECK (mode IN ('preview','execute','canary')),
  canary jsonb,
  restore_of text,
  expires_at timestamptz,
  created_by text NOT NULL,
  created_by_type text NOT NULL DEFAULT 'user' CHECK (created_by_type IN ('user','agent')),
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);

CREATE TABLE changeset_approvals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  changeset_id text NOT NULL,
  payload_hash text NOT NULL,
  reviewer_user_id text NOT NULL,
  reviewer_roles text[] NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approve','reject')),
  comment text,
  state text NOT NULL CHECK (state IN ('pending','approved','rejected','expired','revoked','invalidated')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, changeset_id) REFERENCES changesets (tenant_id, id)
);

CREATE TABLE action_commands (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  changeset_id text NOT NULL,
  site_id text NOT NULL,
  operation text NOT NULL,
  target_id text NOT NULL,
  idempotency_key text NOT NULL,
  payload_hash text NOT NULL,
  state text NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 3,
  lease_owner text,
  lease_until timestamptz,
  fence_token bigint NOT NULL DEFAULT 0,
  remote_marker text NOT NULL,
  remote_id text,
  last_error text,
  outcome jsonb,
  verification jsonb,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, changeset_id) REFERENCES changesets (tenant_id, id)
);

CREATE TABLE publish_attempts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  command_id text NOT NULL,
  attempt_no int NOT NULL,
  kind text NOT NULL CHECK (kind IN ('execute','reconcile','verify')),
  outcome text NOT NULL CHECK (outcome IN ('accepted','timeout_unknown','rejected','error','found','not_found','verified','mismatch','rate_limited')),
  remote_id text,
  detail text,
  request_trace jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL
);

CREATE TABLE schedules (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  content_id text NOT NULL,
  changeset_id text,
  local_datetime text NOT NULL,
  timezone text NOT NULL,
  utc_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('planned','approved','scheduled_local','accepted_remote','published_verified','cancelled','failed')),
  remote_schedule_id text,
  channel text NOT NULL DEFAULT 'cms',
  created_by text NOT NULL,
  cancelled_by text,
  cancel_reason text,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
