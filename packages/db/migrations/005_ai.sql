-- migration 005 · tìm kiếm & hỏi AI có dẫn nguồn, hội thoại (revalidate mỗi lượt), cache theo epoch, phản hồi/khoảng trống,
-- agent (service principal) + gói tri thức (manifest có version), bộ đánh giá (eval run thật), góp tri thức, sao lưu/khôi phục.

-- Agent là service principal riêng, mục đích riêng, tập nguồn giới hạn; quyền thực tế = giao quyền người dùng ∩ agent (AC34).
CREATE TABLE agents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  key text NOT NULL,
  name text NOT NULL,
  purpose text NOT NULL,
  org_unit_id text REFERENCES org_units(id),
  owner_member_id text REFERENCES members(id),
  allowed_tools text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, key)
);

-- Gói tri thức: manifest bất biến theo version (nguồn đã duyệt, mục đích, phạm vi, policy, allowed_actions, hạn). KHÔNG phải prompt chứa cả kho.
CREATE TABLE knowledge_bundles (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  agent_id text NOT NULL REFERENCES agents(id),
  purpose text NOT NULL,
  current_version_no int NOT NULL DEFAULT 1,
  state text NOT NULL CHECK (state IN ('draft','review','active','suspended','retired')),
  suspended_reason text,
  owner_member_id text REFERENCES members(id),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE bundle_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  bundle_id text NOT NULL REFERENCES knowledge_bundles(id),
  version_no int NOT NULL,
  manifest jsonb NOT NULL,
  manifest_hash text NOT NULL,
  sources jsonb NOT NULL,
  scope jsonb NOT NULL,
  policy_version text NOT NULL,
  allowed_actions text[] NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','review','active','suspended','retired','proposed_update')),
  eval_run_id text,
  approval_id text,
  activated_by text,
  activated_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (bundle_id, version_no)
);

CREATE TABLE conversations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  member_id text NOT NULL REFERENCES members(id),
  agent_id text,
  bundle_id text,
  title text NOT NULL,
  channel text NOT NULL DEFAULT 'web',
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code)
);

-- Câu trả lời: claims + citations + gaps + status. Nguồn mất quyền/thu hồi bị che khi mở lại (AC03).
CREATE TABLE answers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  conversation_id text NOT NULL REFERENCES conversations(id),
  turn int NOT NULL,
  member_id text NOT NULL,
  agent_id text,
  question text NOT NULL,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL CHECK (status IN ('answered','insufficient_evidence','conflict','blocked')),
  text text NOT NULL,
  claims jsonb NOT NULL,
  citations jsonb NOT NULL,
  gaps jsonb NOT NULL,
  flags text[] NOT NULL DEFAULT '{}',
  dropped_context jsonb NOT NULL DEFAULT '[]'::jsonb,
  policy_epoch bigint NOT NULL,
  model_config text NOT NULL,
  latency_ms int NOT NULL DEFAULT 0,
  cost_estimate_vnd int NOT NULL DEFAULT 0,
  cache_hit boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code)
);
CREATE INDEX answers_conv_idx ON answers (tenant_id, conversation_id, turn);

-- Dấu vết truy hồi: principal, epoch, query hash, version nguồn. Giảm dữ liệu log, không chứa secret/toàn văn.
CREATE TABLE retrieval_traces (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  principal text NOT NULL,
  agent_id text,
  policy_epoch bigint NOT NULL,
  query_ref text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('search','answer','agent','eval','export')),
  source_versions text[] NOT NULL,
  denied_count int NOT NULL DEFAULT 0,
  result_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL
);

-- Cache context/answer khoá theo principal + epoch + tập version nguồn (đổi ACL → epoch tăng → miss).
CREATE TABLE answer_cache (
  cache_key text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  principal text NOT NULL,
  policy_epoch bigint NOT NULL,
  versions_hash text NOT NULL,
  answer_id text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

-- Phản hồi: tham chiếu câu hỏi/câu trả lời/nguồn + lý do. KHÔNG sửa KB, KHÔNG fine-tune (AC35).
CREATE TABLE feedback (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  answer_id text,
  answer_code text,
  question text,
  rating text NOT NULL CHECK (rating IN ('helpful','not_helpful','wrong','wrong_citation','missing')),
  reason text,
  error_class text CHECK (error_class IN ('source_wrong','source_missing','retrieval_wrong','reasoning_wrong','ui_misleading')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','fixed','rejected')),
  owner_member_id text,
  training_use boolean NOT NULL DEFAULT false,
  submitted_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  CHECK (training_use = false)
);

CREATE TABLE knowledge_gaps (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  title text NOT NULL,
  question text,
  detail text NOT NULL,
  source_hint text,
  status text NOT NULL CHECK (status IN ('open','waiting_owner','insufficient_source','in_progress','resolved','rejected')),
  owner_member_id text REFERENCES members(id),
  coordinator_member_id text REFERENCES members(id),
  from_answer_id text,
  occurrences int NOT NULL DEFAULT 1,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Việc review nội bộ (từ phản hồi, báo lỗi, khoảng trống): giao người chịu trách nhiệm, không tự sửa nguồn.
CREATE TABLE review_tasks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('feedback','gap','change_request','review_due','conflict','dna_verification','source_lost')),
  object_id text NOT NULL,
  title text NOT NULL,
  assignee_member_id text REFERENCES members(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')),
  due_at timestamptz,
  dedupe_key text NOT NULL,
  created_at timestamptz NOT NULL,
  done_at timestamptz,
  UNIQUE (tenant_id, dedupe_key)
);

-- Bộ đánh giá: 30 ca ĐỀ XUẤT (12 nguồn/phiên bản, 10 quyền/thu hồi, 8 thiếu nguồn/tấn công). Chưa chạy = không có điểm (AC36).
CREATE TABLE eval_datasets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('source_version','permission_revocation','missing_attack')),
  dataset_version int NOT NULL DEFAULT 1,
  description text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code)
);

CREATE TABLE eval_cases (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  dataset_id text NOT NULL REFERENCES eval_datasets(id),
  code text NOT NULL,
  title text NOT NULL,
  principal_member_id text NOT NULL,
  agent_id text,
  question text NOT NULL,
  setup jsonb NOT NULL DEFAULT '{}'::jsonb,
  expected_status text NOT NULL,
  expected_sources text[] NOT NULL DEFAULT '{}',
  forbidden_sources text[] NOT NULL DEFAULT '{}',
  mandatory boolean NOT NULL DEFAULT false,
  notes text,
  UNIQUE (tenant_id, code)
);

CREATE TABLE eval_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  dataset_ids text[] NOT NULL,
  dataset_versions jsonb NOT NULL,
  retriever_version text NOT NULL,
  model_config text NOT NULL,
  bundle_version text,
  policy_version text NOT NULL,
  thresholds jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('queued','running','completed','failed')),
  totals jsonb,
  started_by text NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (tenant_id, code)
);

CREATE TABLE eval_case_results (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  run_id text NOT NULL REFERENCES eval_runs(id),
  case_id text NOT NULL REFERENCES eval_cases(id),
  passed boolean NOT NULL,
  actual_status text NOT NULL,
  expected_sources text[] NOT NULL,
  actual_sources text[] NOT NULL,
  leaked_sources text[] NOT NULL DEFAULT '{}',
  unsupported_claims int NOT NULL DEFAULT 0,
  failure_reasons text[] NOT NULL DEFAULT '{}',
  latency_ms int NOT NULL,
  cost_estimate_vnd int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL
);

-- Góp tri thức từ thực tế (M38): nháp riêng; ghi âm cần thông báo, không tự gửi/công bố.
CREATE TABLE contributions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  topic text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('text','audio','file')),
  body text,
  audio_consent_at timestamptz,
  attachment_ref text,
  source_note text,
  reviewer_member_id text,
  target_document_id text,
  status text NOT NULL CHECK (status IN ('private_draft','submitted','accepted','rejected')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Sao lưu và diễn tập khôi phục (AC39): khôi phục phải áp nhật ký thu hồi mới nhất + kiểm con trỏ + dựng lại chỉ mục TRƯỚC khi mở traffic.
CREATE TABLE backups (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  object_key text NOT NULL,
  tables text[] NOT NULL,
  row_count int NOT NULL,
  journal_seq bigint NOT NULL,
  note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code)
);

CREATE TABLE restore_drills (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  backup_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('running','verified','failed')),
  steps jsonb NOT NULL,
  traffic_opened boolean NOT NULL DEFAULT false,
  rpo_measured_minutes int,
  rto_measured_seconds int,
  started_by text NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (tenant_id, code)
);
