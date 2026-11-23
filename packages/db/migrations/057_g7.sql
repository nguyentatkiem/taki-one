-- TAKI PEOPLE OS · migration 057 · nhóm G7: Tổng quan, Phân tích nguồn lực, AI Agent, Quản trị và bảo vệ dữ liệu.
-- Mọi bảng có tenant_id (RLS bật ở cuối file). Không lưu số tài khoản thô, CCCD hay lương cá nhân trong bảng AI/telemetry.

-- ---------- AI agent ----------
-- Định nghĩa 8 vai trò logic: tool allowlist, quyền dữ liệu cần có của người yêu cầu, trần ngân sách (không tự nâng).
CREATE TABLE agent_definitions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  agent_key text NOT NULL CHECK (agent_key IN ('A01','A02','A03','A04','A05','A06','A07','A08')),
  code text NOT NULL,
  label text NOT NULL,
  description text NOT NULL,
  tools text[] NOT NULL,
  data_permissions text[] NOT NULL,
  human_gate text NOT NULL,
  max_tool_calls int NOT NULL CHECK (max_tool_calls > 0),
  max_tokens int NOT NULL CHECK (max_tokens > 0),
  cost_cap_minor bigint NOT NULL DEFAULT 0,
  deadline_minutes int NOT NULL DEFAULT 15,
  prompt_version text NOT NULL,
  featured boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, agent_key)
);

-- Ngân sách token theo tháng của tenant (trần do người có quyền đặt; agent không tự tăng).
CREATE TABLE agent_budgets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  period text NOT NULL,
  token_limit int NOT NULL CHECK (token_limit >= 0),
  cost_cap_minor bigint NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, period)
);

CREATE TABLE agent_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL,
  agent_key text NOT NULL,
  trace_code text NOT NULL,
  task text NOT NULL,
  mission text NOT NULL,
  period text,
  resource_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  requested_by text NOT NULL,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  tool_allowlist text[] NOT NULL,
  budget jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','needs_review','completed','insufficient_data','output_rejected','budget_exceeded','blocked','frozen','cancelled','failed')),
  status_reason text,
  job_id text,
  output jsonb,
  validation_errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  checkpoint jsonb,
  tokens_in int NOT NULL DEFAULT 0,
  tokens_out int NOT NULL DEFAULT 0,
  cost_minor bigint NOT NULL DEFAULT 0,
  tool_calls int NOT NULL DEFAULT 0,
  model text,
  prompt_version text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, trace_code),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id)
);
CREATE INDEX agent_runs_tenant_idx ON agent_runs (tenant_id, legal_entity_id, created_at DESC);

-- Mỗi lần gọi tool qua gateway: tham số đã che, kết quả tóm tắt; lời gọi bị từ chối cũng được ghi.
CREATE TABLE agent_tool_calls (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  seq int NOT NULL,
  tool text NOT NULL,
  args_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome text NOT NULL CHECK (outcome IN ('allowed','denied','skipped')),
  result_summary text,
  evidence_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, run_id, seq),
  FOREIGN KEY (tenant_id, run_id) REFERENCES agent_runs (tenant_id, id)
);

-- Bằng chứng cấp cho agent (đã lọc quyền): snapshot + locator + as_of; nội dung nguồn ngoài là dữ liệu không đáng tin.
CREATE TABLE agent_evidence (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  snapshot_id text NOT NULL,
  locator text NOT NULL,
  as_of text NOT NULL,
  summary text,
  numbers text[] NOT NULL DEFAULT ARRAY[]::text[],
  untrusted boolean NOT NULL DEFAULT false,
  injection_flags text[] NOT NULL DEFAULT ARRAY[]::text[],
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES agent_runs (tenant_id, id)
);

-- Đề xuất chờ người duyệt. accepted không có nghĩa đã thực hiện (execution_status tách riêng).
CREATE TABLE agent_proposals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  seq int NOT NULL,
  action_type text NOT NULL,
  target_id text NOT NULL,
  expected_version int NOT NULL,
  title text NOT NULL,
  rationale text NOT NULL,
  required_human_role text NOT NULL,
  review_permission text NOT NULL,
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review','accepted','rejected','needs_more_data')),
  execution_status text NOT NULL DEFAULT 'not_executed' CHECK (execution_status IN ('not_executed','done_by_human','superseded')),
  reviewed_by text,
  reviewed_at timestamptz,
  review_reason text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES agent_runs (tenant_id, id)
);

-- Nhãn phản hồi theo từng case; append-only, không sửa/xoá dữ liệu gốc (T107).
CREATE TABLE agent_feedback_labels (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  proposal_id text,
  case_ref text NOT NULL,
  label text NOT NULL CHECK (label IN ('confirmed','false_positive','needs_more_data')),
  cause text,
  note text,
  period text,
  labeled_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES agent_runs (tenant_id, id)
);

-- Thống kê ngày do consumer outbox cập nhật (idempotent theo inbox_receipts, T109).
CREATE TABLE agent_daily_stats (
  tenant_id text NOT NULL REFERENCES tenants(id),
  day date NOT NULL,
  agent_key text NOT NULL,
  runs_finished int NOT NULL DEFAULT 0,
  tokens int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day, agent_key)
);

-- Bài học: không tự áp dụng; cần đánh giá holdout nhiều kỳ + duyệt phiên bản (approval kind lesson, T106).
CREATE TABLE lessons (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL,
  agent_key text NOT NULL,
  title text NOT NULL,
  statement text NOT NULL,
  rationale text,
  applicability jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_run_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  source_label_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  owner_id text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','evaluated','pending_approval','approved','rejected','retired')),
  eval jsonb,
  eval_passed boolean NOT NULL DEFAULT false,
  version_no int NOT NULL DEFAULT 1,
  previous_version_id text,
  approval_id text,
  expires_on date,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- Tài liệu quy chế/HR làm nguồn cho agent tri thức. body là dữ liệu không đáng tin (T097).
CREATE TABLE knowledge_documents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('policy','hr_document','comment','external')),
  title text NOT NULL,
  body text NOT NULL,
  topics text[] NOT NULL DEFAULT ARRAY[]::text[],
  source text NOT NULL,
  status text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved','draft','untrusted','retired')),
  effective_from date,
  version_no int NOT NULL DEFAULT 1,
  uploaded_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- ---------- Phân tích ----------
-- Số liệu tổng hợp lịch sử nhập từ hệ thống cũ (minh hoạ): chỉ tổng theo kỳ/đơn vị, không có dòng cá nhân.
CREATE TABLE labor_cost_history (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL,
  period text NOT NULL,
  unit_key text NOT NULL DEFAULT '*',
  population int NOT NULL,
  gross numeric(20,2) NOT NULL,
  employer_contributions numeric(20,2) NOT NULL,
  other_costs numeric(20,2) NOT NULL DEFAULT 0,
  employer_cost numeric(20,2) NOT NULL,
  net numeric(20,2),
  source text NOT NULL,
  import_batch_id text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, period, unit_key),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id)
);

-- Kịch bản định biên: tách khỏi số thực tế, lưu đầu vào + giả định + kết quả ước tính.
CREATE TABLE workforce_scenarios (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL,
  name text NOT NULL,
  period text NOT NULL,
  inputs jsonb NOT NULL,
  result jsonb NOT NULL,
  assumptions jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- Nội dung tệp xuất (bản demo lưu trong DB; production dùng object storage có mã hoá).
CREATE TABLE export_blobs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  file_id text NOT NULL,
  content text NOT NULL,
  sha256 text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- ---------- Quản trị và bảo vệ dữ liệu ----------
CREATE TABLE access_simulations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text,
  subject_user_id text NOT NULL,
  target_employment_id text NOT NULL,
  field text NOT NULL,
  action text NOT NULL,
  allowed boolean NOT NULL,
  explanation jsonb NOT NULL,
  simulated_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- Cấp quyền tạm: cần người khác duyệt (approval kind access_grant), có hạn, tự thu hồi khi hết hạn.
CREATE TABLE access_grants (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  user_id text NOT NULL,
  role text NOT NULL,
  reason text NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_to timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','rejected','expired','revoked')),
  approval_id text,
  roles_before text[],
  requested_by text NOT NULL,
  decided_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE retention_rules (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  category text NOT NULL,
  label text NOT NULL,
  data_kinds text[] NOT NULL,
  retention_text text NOT NULL,
  policy_status text NOT NULL DEFAULT 'pending_policy' CHECK (policy_status IN ('pending_policy','approved')),
  after_expiry text NOT NULL,
  erasable_on_request boolean NOT NULL DEFAULT false,
  note text,
  owner text,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, category)
);

CREATE TABLE legal_holds (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL,
  title text NOT NULL,
  reason text NOT NULL,
  categories text[] NOT NULL,
  employment_ids text[],
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','released')),
  placed_by text NOT NULL,
  placed_at timestamptz NOT NULL,
  released_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- Yêu cầu dữ liệu cá nhân: xem trước phần được xoá / phải giữ kèm lý do; duyệt (approval kind privacy_request) rồi mới thực hiện.
CREATE TABLE privacy_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('erasure','access','rectification','restriction')),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval','approved','completed','rejected')),
  preview jsonb NOT NULL,
  subject_hash text NOT NULL,
  approval_id text,
  requested_by text NOT NULL,
  decided_by text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE privacy_request_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  request_id text NOT NULL,
  category text NOT NULL,
  label text NOT NULL,
  object_type text NOT NULL,
  object_count int NOT NULL DEFAULT 0,
  action text NOT NULL CHECK (action IN ('erase','retain','restrict')),
  reason text NOT NULL,
  legal_hold_id text,
  retention_rule_id text,
  executed_at timestamptz,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES privacy_requests (tenant_id, id)
);

-- Cài đặt riêng tư/thông báo của tenant (vị trí chỉ khi chấm công, sinh trắc học mặc định tắt, xuất có watermark).
CREATE TABLE tenant_privacy_settings (
  tenant_id text PRIMARY KEY REFERENCES tenants(id),
  location_mode text NOT NULL DEFAULT 'checkin_only' CHECK (location_mode IN ('checkin_only','off')),
  biometric_enabled boolean NOT NULL DEFAULT false,
  restricted_export boolean NOT NULL DEFAULT true,
  export_watermark boolean NOT NULL DEFAULT true,
  notify_access_anomaly boolean NOT NULL DEFAULT true,
  notify_connector boolean NOT NULL DEFAULT true,
  notify_retention boolean NOT NULL DEFAULT true,
  updated_by text,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Diễn tập sao lưu/khôi phục trên dữ liệu demo: đếm + hash snapshot/ledger/payment, đo RPO/RTO thực tế (T117).
CREATE TABLE backup_drills (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','passed','failed','cancelled')),
  job_id text,
  simulate_corruption boolean NOT NULL DEFAULT false,
  results jsonb,
  rpo_seconds numeric(12,3),
  rto_ms int,
  backup_point timestamptz,
  note text NOT NULL,
  requested_by text NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- Báo lỗi từ trình duyệt: chỉ lưu sau scrubTelemetry (không lương, không định danh, T012).
CREATE TABLE client_error_reports (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  user_id text NOT NULL,
  route text NOT NULL,
  component text,
  message text NOT NULL,
  stack text,
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

SELECT taki_enable_rls();
