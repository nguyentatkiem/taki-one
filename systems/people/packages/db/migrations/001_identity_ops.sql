-- TAKI PEOPLE OS · migration 001 · danh tính, phạm vi, vận hành nền
-- Quy ước: id text opaque; bảng nghiệp vụ có tenant_id (+ legal_entity_id khi áp dụng); FK composite giữ tenant.
-- Tiền numeric (chuỗi decimal ở API), phút là integer, thời điểm timestamptz UTC, ngày nghiệp vụ date.
-- Khoảng hiệu lực [valid_from, valid_to), valid_to null = chưa kết thúc.

CREATE OR REPLACE FUNCTION taki_enable_rls() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  t text;
  system_tables text[] := ARRAY['tenants','users','sessions','login_attempts','jobs','outbox_events','inbox_receipts','dead_letters','memberships','schema_migrations'];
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
  -- Bảng bất biến (append-only): không UPDATE/DELETE từ runtime role
  REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM taki_app;
  IF to_regclass('public.attendance_events') IS NOT NULL THEN EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON attendance_events FROM taki_app'; END IF;
  IF to_regclass('public.leave_ledger') IS NOT NULL THEN EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON leave_ledger FROM taki_app'; END IF;
  IF to_regclass('public.payroll_calc_lines') IS NOT NULL THEN EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON payroll_calc_lines FROM taki_app'; END IF;
  IF to_regclass('public.bank_observations') IS NOT NULL THEN EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON bank_observations FROM taki_app'; END IF;
  IF to_regclass('public.time_snapshot_rows') IS NOT NULL THEN EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON time_snapshot_rows FROM taki_app'; END IF;
END $$;

CREATE TABLE tenants (
  id text PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  currency text NOT NULL DEFAULT 'VND',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleting')),
  is_demo boolean NOT NULL DEFAULT true,
  privacy_threshold int NOT NULL DEFAULT 5,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  mfa_enabled boolean NOT NULL DEFAULT false,
  is_service boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  tenant_id text REFERENCES tenants(id),
  legal_entity_id text,
  mfa_verified_at timestamptz,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE TABLE login_attempts (
  email_hash text NOT NULL,
  ip text,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX login_attempts_idx ON login_attempts (email_hash, occurred_at);

CREATE TABLE legal_entities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  short_name text NOT NULL,
  tax_code_masked text,
  country text NOT NULL DEFAULT 'VN',
  currency text NOT NULL DEFAULT 'VND',
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  address text,
  payroll_enabled boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

-- Membership: vai trò + phạm vi (pháp nhân, đơn vị, bản thân) + trường bị chặn thêm, có hiệu lực thời gian.
CREATE TABLE memberships (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  user_id text NOT NULL REFERENCES users(id),
  roles text[] NOT NULL,
  legal_entity_ids text[],            -- null = mọi pháp nhân của tenant
  scope_mode text NOT NULL DEFAULT 'entity' CHECK (scope_mode IN ('entity','units','self')),
  unit_ids text[],                    -- scope_mode = units: đơn vị được giao (gồm cả đơn vị con)
  employment_id text,                 -- liên kết hồ sơ của chính người dùng (cổng nhân viên)
  field_denies text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','invited')),
  valid_from date,
  valid_to date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id)
);

-- Hàng đợi job (bảng hệ thống: worker lấy job xuyên tenant; mỗi job mang tenant_id, handler kiểm tra lại scope).
CREATE TABLE jobs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text,
  queue text NOT NULL CHECK (queue IN ('time','payroll','export','import','agent','report','notify','outbox')),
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

-- Envelope sự kiện: không nhúng lương/tài khoản; payload chỉ id/hash/scope.
CREATE TABLE outbox_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text,
  aggregate_type text NOT NULL,
  aggregate_id text NOT NULL,
  aggregate_version int NOT NULL DEFAULT 1,
  type text NOT NULL,
  schema_version int NOT NULL DEFAULT 1,
  correlation_id text NOT NULL,
  causation_id text,
  actor_ref text,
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
  tenant_id text,
  source text NOT NULL,
  error_class text NOT NULL,
  redacted_payload jsonb,
  operator_note text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL
);

CREATE TABLE idempotency_keys (
  key text PRIMARY KEY,
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  route text NOT NULL,
  request_hash text NOT NULL,
  completed boolean NOT NULL DEFAULT false,
  status_code int,
  response jsonb,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

-- Audit append-only: không chứa bí mật/PII đầy đủ; có con trỏ bản ghi và lý do.
CREATE TABLE audit_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text,
  actor_id text NOT NULL,
  actor_name text,
  actor_type text NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user','agent','system')),
  action text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  summary text NOT NULL,
  reason text,
  before_redacted jsonb,
  after_redacted jsonb,
  outcome text NOT NULL DEFAULT 'allowed' CHECK (outcome IN ('allowed','denied')),
  trace_id text NOT NULL,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX audit_tenant_time_idx ON audit_events (tenant_id, occurred_at DESC);
CREATE INDEX audit_object_idx ON audit_events (tenant_id, object_type, object_id);

-- Freeze AI/tự động hoá: chặn job/action mới, không xoá giao dịch đã ghi.
CREATE TABLE automation_freezes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  scope_type text NOT NULL CHECK (scope_type IN ('tenant','legal_entity','agent')),
  scope_id text,
  reason text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  frozen_by text NOT NULL,
  frozen_at timestamptz NOT NULL,
  unfrozen_by text,
  unfrozen_at timestamptz,
  unfreeze_reason text
);

-- Tệp: checksum, phân loại, chính sách lưu trữ; nội dung ở object storage (thư mục cục bộ khi demo).
CREATE TABLE files (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text,
  owner_type text NOT NULL,
  owner_id text NOT NULL,
  name text NOT NULL,
  mime text NOT NULL,
  size_bytes bigint NOT NULL,
  checksum text NOT NULL,
  classification text NOT NULL DEFAULT 'internal' CHECK (classification IN ('internal','confidential','restricted')),
  retention_policy text NOT NULL DEFAULT 'default',
  storage_key text NOT NULL,
  scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending','clean','infected','skipped')),
  encrypted boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- URL tải ký ngắn hạn: quyền được kiểm tra lại khi tải (T007).
CREATE TABLE signed_urls (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  file_id text NOT NULL,
  created_by text NOT NULL,
  purpose text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL
);

-- Thông báo: chỉ báo có việc/phiếu, không chứa số tiền hay tệp đầy đủ.
CREATE TABLE notifications (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  user_id text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  body text,
  link text,
  read_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX notifications_user_idx ON notifications (tenant_id, user_id, created_at DESC);

-- Xuất báo cáo: job có quyền, watermark, hết hạn; scope_hash ghi phạm vi tại lúc tạo.
CREATE TABLE report_exports (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text,
  kind text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  scope_hash text NOT NULL,
  include_salary boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','ready','failed','expired')),
  job_id text,
  file_id text,
  watermark text,
  row_count int,
  suppressed_groups int NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

-- Kết nối/adapter: capability registry, mock tách live; chưa verified thì không bật live.
CREATE TABLE connectors (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text,
  kind text NOT NULL CHECK (kind IN ('attendance_device','sso','crm','erp','bank_file','bank_api','e_sign','tax','insurance','lms','csv_import')),
  name text NOT NULL,
  provider text NOT NULL,
  mode text NOT NULL DEFAULT 'mock' CHECK (mode IN ('mock','file','live')),
  verified boolean NOT NULL DEFAULT false,
  capability jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'not_configured' CHECK (status IN ('healthy','degraded','offline','not_configured','disabled')),
  secret_ref text,
  owner text,
  last_test_at timestamptz,
  last_sync_at timestamptz,
  checkpoint text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- Nhập dữ liệu hai pha preview/commit, idempotent theo file hash + mapping version (T015).
CREATE TABLE import_batches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text,
  kind text NOT NULL,
  file_name text NOT NULL,
  file_hash text NOT NULL,
  mapping_version text NOT NULL,
  date_format text,
  status text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview','committed','failed','partial','cancelled')),
  total_rows int NOT NULL DEFAULT 0,
  ok_rows int NOT NULL DEFAULT 0,
  error_rows int NOT NULL DEFAULT 0,
  errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  preview jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  committed_at timestamptz,
  UNIQUE (tenant_id, kind, file_hash, mapping_version)
);
