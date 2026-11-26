-- TAKI WORKSPACE · migration 005 · AI agent, tự động hoá, quản trị, bảo mật, tích hợp, sao lưu

-- Tác tử AI: mức hành động (read | draft | execute_after_confirm), công cụ được cấp, hạn mức
CREATE TABLE ai_agents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  key text NOT NULL,
  name text NOT NULL,
  description text,
  kind text NOT NULL CHECK (kind IN ('assistant','conversation','task','knowledge','meeting','performance','report','hr','marketing','it')),
  enabled boolean NOT NULL DEFAULT true,
  action_level text NOT NULL DEFAULT 'draft' CHECK (action_level IN ('read','draft','execute_after_confirm')),
  tools text[] NOT NULL DEFAULT ARRAY[]::text[],
  -- {departments:[...], audience:'members'|'department'|'company'}
  access jsonb NOT NULL DEFAULT '{}'::jsonb,
  owner_member_id text,
  monthly_budget_vnd bigint,
  schedule text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, key)
);

-- Quy tắc tự động có phạm vi cụ thể (nhắc việc cá nhân bật trước được; giao việc cho người khác luôn là bản nháp)
CREATE TABLE ai_rules (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  description text,
  trigger text NOT NULL CHECK (trigger IN ('message_tag','task_overdue','schedule','meeting_ended')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  action text NOT NULL CHECK (action IN ('create_task_draft','remind_owner','summarize_unread','draft_minutes','weekly_report')),
  scope text NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal','team','company')),
  owner_member_id text NOT NULL,
  agent_id text,
  enabled boolean NOT NULL DEFAULT false,
  last_run_at timestamptz,
  run_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Mỗi lần gọi: tác nhân, người uỷ quyền, phạm vi, đầu vào đã giảm dữ liệu, kết quả, thời gian, chi phí
CREATE TABLE ai_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  agent_id text,
  rule_id text,
  kind text NOT NULL,
  title text,
  delegated_by text,
  actor text NOT NULL,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  input_redacted jsonb,
  output jsonb,
  tool_calls jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed','cancelled','stopped_budget')),
  progress int NOT NULL DEFAULT 0,
  error text,
  idempotency_key text,
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms int,
  cost_vnd bigint NOT NULL DEFAULT 0,
  tokens int NOT NULL DEFAULT 0,
  timeout_seconds int NOT NULL DEFAULT 120,
  cancelled_by text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX ai_runs_idx ON ai_runs (tenant_id, created_at DESC);

CREATE TABLE ai_budgets (
  tenant_id text NOT NULL REFERENCES tenants(id),
  month text NOT NULL,
  limit_vnd bigint NOT NULL,
  spent_vnd bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, month)
);

CREATE TABLE assistant_threads (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL,
  title text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE assistant_messages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  thread_id text NOT NULL REFERENCES assistant_threads(id),
  role text NOT NULL CHECK (role IN ('user','assistant')),
  body text NOT NULL,
  output jsonb,
  run_id text,
  created_at timestamptz NOT NULL
);

-- Lời mời: có hạn dùng, gắn doanh nghiệp và vai trò
CREATE TABLE invitations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  email text NOT NULL,
  full_name text,
  roles text[] NOT NULL,
  kind text NOT NULL DEFAULT 'employee' CHECK (kind IN ('employee','guest')),
  department_id text,
  title text,
  conversation_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  guest_expires_at timestamptz,
  token_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  invited_by text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL
);

-- Nghỉ việc: khoá phiên, thu hồi token, dừng tin hẹn giờ, bàn giao, giữ lịch sử (AC15)
CREATE TABLE offboarding_cases (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL,
  initiated_by text NOT NULL,
  effective_at timestamptz NOT NULL,
  reason text,
  default_handover_member_id text,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','completed')),
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL,
  completed_at timestamptz,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE handover_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  case_id text NOT NULL REFERENCES offboarding_cases(id),
  object_type text NOT NULL CHECK (object_type IN ('task','conversation','document','project','scheduled_message','meeting','approval')),
  object_id text NOT NULL,
  title text NOT NULL,
  to_member_id text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','transferred','stopped','kept')),
  done_at timestamptz
);

-- Truy cập đặc biệt vào nội dung (điều tra nội bộ): quyền riêng, lý do, thời hạn, phê duyệt, nhật ký
CREATE TABLE access_grants (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  requester_member_id text NOT NULL,
  subject_member_id text,
  scope text NOT NULL CHECK (scope IN ('conversation','member_messages')),
  target_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  reason text NOT NULL,
  starts_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected','expired','revoked')),
  approved_by text,
  approved_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Chính sách lưu trữ theo loại dữ liệu (xoá phải tính bản xem trước, chỉ mục tìm kiếm, dữ liệu AI)
CREATE TABLE retention_policies (
  tenant_id text NOT NULL REFERENCES tenants(id),
  data_type text NOT NULL CHECK (data_type IN ('chat','files','recordings','reviews','audit','ai')),
  months int NOT NULL,
  note text,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, data_type)
);

-- Tích hợp: OAuth/tài khoản dịch vụ giới hạn quyền; chưa đánh giá thì không bật
CREATE TABLE integrations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('microsoft365','google_workspace','jira','hrm','crm','email','calendar_external','storage')),
  name text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'not_connected' CHECK (status IN ('not_connected','evaluating','connected','error','disabled')),
  scopes text[] NOT NULL DEFAULT ARRAY[]::text[],
  evaluation_note text,
  secret_ref text,
  webhook_secret_ref text,
  connected_by text,
  connected_at timestamptz,
  last_sync_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE backups (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('scheduled','manual')),
  status text NOT NULL CHECK (status IN ('running','succeeded','failed')),
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  size_bytes bigint,
  checksum text,
  location text,
  row_counts jsonb
);

-- Kiểm thử khôi phục: đo RPO/RTO thực tế (AC16)
CREATE TABLE restore_tests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  backup_id text REFERENCES backups(id),
  status text NOT NULL CHECK (status IN ('running','succeeded','failed')),
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  rpo_minutes numeric,
  rto_minutes numeric,
  checks jsonb NOT NULL DEFAULT '[]'::jsonb,
  run_by text NOT NULL
);

CREATE TABLE security_alerts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('anomalous_login','mass_download','failed_mfa','external_share','backup_failed')),
  member_id text,
  detail text NOT NULL,
  severity text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolved_by text
);
