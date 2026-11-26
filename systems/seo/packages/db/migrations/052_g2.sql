-- TAKI SEO AGENT OS · migration 052 · bảng bổ sung của nhóm màn G2 (chỉ nhóm G2 sửa file này)
-- Bảng mới phải có tenant_id; khoá ngoại theo cặp (tenant_id, id). Kết thúc bằng taki_enable_rls().
-- S08 nhãn từ khoá, S09 lịch sử mapping cụm (rollback), S10 lý do cạnh + nguồn node, S11 trạng thái theo dõi
-- đối thủ + snippet SERP, S08/S11 bản ghi chạy nghiên cứu (keyword/SERP) gắn reservation ngân sách,
-- S13 baseline lộ trình.

-- S08: nhãn tự do của từ khoá (Gắn nhãn)
ALTER TABLE keywords ADD COLUMN IF NOT EXISTS labels text[] NOT NULL DEFAULT ARRAY[]::text[];

-- S10: cạnh quan hệ phải có lý do; node có nguồn
ALTER TABLE topic_edges ADD COLUMN IF NOT EXISTS reason text;
ALTER TABLE topics ADD COLUMN IF NOT EXISTS source text;

-- S11: đối thủ do doanh nghiệp xác nhận, có thể bỏ theo dõi; kết quả SERP có snippet và gắn lần chạy
ALTER TABLE competitors ADD COLUMN IF NOT EXISTS tracked boolean NOT NULL DEFAULT true;
ALTER TABLE competitors ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE competitors ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;
ALTER TABLE serp_results ADD COLUMN IF NOT EXISTS snippet text;
ALTER TABLE serp_snapshots ADD COLUMN IF NOT EXISTS research_run_id text;

-- S08/S11: lần chạy nghiên cứu qua provider (mock ở demo). Ước tính → giữ chỗ ngân sách → settle/release.
CREATE TABLE research_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('keyword_research','serp_capture')),
  provider text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  state text NOT NULL CHECK (state IN ('queued','running','done','error','quota_exceeded','blocked')),
  estimated_minor bigint NOT NULL DEFAULT 0,
  actual_minor bigint,
  currency text NOT NULL DEFAULT 'VND',
  budget_reservation_id text,
  job_id text,
  result jsonb,
  error text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);
CREATE INDEX research_runs_scope_idx ON research_runs (tenant_id, project_id, created_at DESC);

-- S09: lịch sử mapping cụm theo phiên bản để hoàn tác (rollback) có lý do
CREATE TABLE cluster_mapping_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('commit','split','merge','rollback','assign')),
  reason text NOT NULL,
  preview_id text,
  affected_cluster_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  before_state jsonb NOT NULL,
  after_state jsonb NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL,
  rolled_back_at timestamptz,
  rolled_back_by text,
  rollback_of text,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);
CREATE INDEX cluster_mapping_versions_scope_idx ON cluster_mapping_versions (tenant_id, project_id, created_at DESC);

-- S13: khoá baseline lộ trình (ảnh chụp due/state/estimate để đo trôi lịch)
CREATE TABLE roadmap_baselines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  name text NOT NULL,
  note text,
  snapshot jsonb NOT NULL,
  item_count int NOT NULL,
  locked_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

SELECT taki_enable_rls();
