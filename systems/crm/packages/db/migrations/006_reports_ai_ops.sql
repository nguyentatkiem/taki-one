-- TAKI CRM & SALES OS · migration 006 · báo cáo/dự báo, xuất dữ liệu, AI Agent, kết nối/webhook, sao lưu (đặc tả mục 13, 14, 16, 17)

-- Mục tiêu doanh số theo kỳ (người hoặc đội).
CREATE TABLE sales_targets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  period text NOT NULL,
  member_id text REFERENCES members(id),
  team_id text REFERENCES teams(id),
  amount numeric(18,2) NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  set_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Snapshot dự báo (chốt): giữ xác suất giai đoạn tại thời điểm chụp, không bị viết lại khi đổi cấu hình pipeline.
CREATE TABLE forecast_snapshots (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  period text NOT NULL,
  team_id text REFERENCES teams(id),
  owner_id text REFERENCES members(id),
  definition_version text NOT NULL,
  open_total numeric(18,2) NOT NULL,
  weighted_total numeric(18,2) NOT NULL,
  commit_total numeric(18,2),
  won_total numeric(18,2) NOT NULL,
  target numeric(18,2),
  currency text NOT NULL DEFAULT 'VND',
  -- [{opportunity_id, code, owner_id, stage_id, stage_name, probability, amount, expected_close_date}]
  lines jsonb NOT NULL,
  note text,
  taken_by text NOT NULL,
  taken_at timestamptz NOT NULL
);

-- Cam kết quản lý (nhận định có người chốt + lý do), hiển thị riêng, không cộng vào pipeline trọng số.
CREATE TABLE forecast_commits (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  period text NOT NULL,
  owner_id text REFERENCES members(id),
  team_id text REFERENCES teams(id),
  amount numeric(18,2) NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  opportunity_ids text[] NOT NULL DEFAULT '{}',
  reason text NOT NULL,
  committed_by text NOT NULL,
  committed_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Job xuất dữ liệu: chỉ gồm bản ghi có quyền TẠI LÚC CHẠY; link tải ngắn hạn kiểm tra lại quyền (AC29). Audit người xuất + phạm vi.
CREATE TABLE export_jobs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('leads','customers','opportunities','report')),
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL CHECK (status IN ('queued','running','ready','failed','expired','revoked')),
  row_count int,
  excluded_count int,
  scope_snapshot jsonb,
  content text,
  token_hash text,
  expires_at timestamptz,
  download_count int NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  finished_at timestamptz,
  error text
);

-- Định nghĩa Agent: nhiệm vụ, đầu vào, dữ liệu được phép, công cụ, trigger, chất lượng, chi phí, người chịu trách nhiệm, phiên bản.
CREATE TABLE ai_agents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  key text NOT NULL,
  name text NOT NULL,
  description text,
  agent_version text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','testing','enabled','disabled')),
  enabled boolean NOT NULL DEFAULT false,
  trigger text NOT NULL,
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  inputs text[] NOT NULL DEFAULT '{}',
  allowed_data text[] NOT NULL DEFAULT '{}',
  tools text[] NOT NULL DEFAULT '{}',
  output_quality text,
  monthly_budget_vnd numeric(18,2),
  daily_quota int,
  timeout_seconds int NOT NULL DEFAULT 60,
  max_retries int NOT NULL DEFAULT 2,
  owner_member_id text REFERENCES members(id),
  proposed_by text,
  approved_by text,
  approved_at timestamptz,
  last_eval jsonb,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, key)
);

-- Mỗi lần chạy: run_id, agent_version, trigger, nguồn được dùng (record_id + as_of), tool call, trạng thái, chi phí, người duyệt.
-- steps: các bước có trạng thái riêng để dừng giữa chừng/retry không lặp tác dụng (AC30).
CREATE TABLE ai_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  agent_id text REFERENCES ai_agents(id),
  agent_key text,
  agent_version text,
  kind text NOT NULL,
  title text NOT NULL,
  trigger text NOT NULL DEFAULT 'user',
  delegated_by text,
  actor text NOT NULL,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  tool_calls jsonb NOT NULL DEFAULT '[]'::jsonb,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL CHECK (status IN ('queued','running','succeeded','failed','stopped','blocked')),
  progress int NOT NULL DEFAULT 0,
  input_redacted jsonb,
  output jsonb,
  error text,
  cost_vnd numeric(18,2) NOT NULL DEFAULT 0,
  tokens int NOT NULL DEFAULT 0,
  idempotency_key text,
  is_dry_run boolean NOT NULL DEFAULT false,
  approved_by text,
  stop_requested_at timestamptz,
  stop_requested_by text,
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms int,
  created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX ai_runs_idem_uq ON ai_runs (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX ai_runs_agent_idx ON ai_runs (tenant_id, agent_id, created_at DESC);

CREATE TABLE ai_budgets (
  tenant_id text NOT NULL REFERENCES tenants(id),
  month text NOT NULL,
  limit_vnd numeric(18,2) NOT NULL,
  spent_vnd numeric(18,2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, month)
);

-- Bản nháp hành động do AI soạn: chưa xác nhận thì chưa thực thi; xác nhận ghi người duyệt cuối + liên kết nguồn.
CREATE TABLE ai_drafts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  run_id text REFERENCES ai_runs(id),
  kind text NOT NULL CHECK (kind IN ('follow_up_draft','task_draft','note_draft','summary_draft','call_plan')),
  target_type text,
  target_id text,
  payload jsonb NOT NULL,
  source_ids text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed','discarded','executed','blocked')),
  blocked_reason text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  confirmed_by text,
  confirmed_at timestamptz,
  executed_ref text,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE assistant_threads (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL REFERENCES members(id),
  title text NOT NULL,
  context_type text,
  context_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE assistant_messages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  thread_id text NOT NULL REFERENCES assistant_threads(id),
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text,
  output jsonb,
  run_id text,
  created_at timestamptz NOT NULL
);

-- Bộ đánh giá (golden set đã ẩn danh): phân loại, thiếu dữ liệu, từ chối liên hệ, prompt injection, quyền bị thu hồi, báo giá cũ.
CREATE TABLE ai_evaluations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  agent_id text NOT NULL REFERENCES ai_agents(id),
  agent_version text NOT NULL,
  cases_total int NOT NULL,
  passed int NOT NULL,
  permission_errors int NOT NULL,
  content_errors int NOT NULL DEFAULT 0,
  draft_acceptance_rate numeric(5,2),
  details jsonb NOT NULL DEFAULT '[]'::jsonb,
  run_by text NOT NULL,
  run_at timestamptz NOT NULL
);

-- Kết nối: Workspace, Ads, tài chính, đào tạo (LMS), hệ thống đơn hàng, kênh nhắn tin. Trạng thái + năng lực đã xác minh.
-- Bí mật lưu ở secret manager (chỉ lưu tham chiếu), không lưu token vào CSDL hay lịch sử.
CREATE TABLE integrations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  key text NOT NULL,
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('workspace','ads','finance','lms','orders','messaging','hr','website')),
  status text NOT NULL CHECK (status IN ('not_connected','evaluating','connected','error','disabled')),
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_ref text,
  last_sync_at timestamptz,
  last_error text,
  last_error_at timestamptz,
  affected_records int NOT NULL DEFAULT 0,
  owner_member_id text REFERENCES members(id),
  note text,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, key)
);

-- Webhook nhận vào: xác minh chữ ký + timestamp, chống replay/trùng (unique event), log theo correlation_id.
CREATE TABLE webhook_receipts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  source text NOT NULL,
  event_id text NOT NULL,
  event_type text,
  signature_ok boolean NOT NULL,
  sent_at timestamptz,
  status text NOT NULL CHECK (status IN ('accepted','processed','rejected_signature','rejected_replay','duplicate','failed','dead_letter')),
  error text,
  attempts int NOT NULL DEFAULT 1,
  payload_redacted jsonb,
  correlation_id text NOT NULL,
  received_at timestamptz NOT NULL,
  processed_at timestamptz,
  replayed_by text,
  UNIQUE (tenant_id, source, event_id)
);

-- Sao lưu và kiểm thử khôi phục (bằng chứng RPO/RTO, khôi phục cả ACL, mapping ID, audit).
CREATE TABLE backups (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('scheduled','manual')),
  status text NOT NULL CHECK (status IN ('running','succeeded','failed')),
  encrypted boolean NOT NULL DEFAULT true,
  row_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  checksum text,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  created_by text
);

CREATE TABLE restore_tests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  backup_id text NOT NULL REFERENCES backups(id),
  status text NOT NULL CHECK (status IN ('passed','failed')),
  checks jsonb NOT NULL DEFAULT '[]'::jsonb,
  rpo_minutes int,
  rto_minutes numeric(8,2),
  run_by text NOT NULL,
  run_at timestamptz NOT NULL
);

-- Cảnh báo vận hành: SLA lead, import lỗi, webhook lỗi, chi phí agent, truy cập bị từ chối bất thường.
CREATE TABLE ops_alerts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('low','medium','high')),
  detail text NOT NULL,
  object_type text,
  object_id text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolved_by text
);
