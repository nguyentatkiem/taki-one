-- TAKI Đơn hàng · Hợp đồng · Thanh toán · migration 001 · danh tính, phiên, vận hành nền
-- Quy ước: id text opaque; mọi bản ghi thuộc doanh nghiệp có tenant_id (RLS cách ly); thời điểm timestamptz UTC.
-- Bảng nghiệp vụ có cột version (optimistic concurrency) khi có lệnh sửa.

CREATE OR REPLACE FUNCTION taki_enable_rls() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  t text;
  system_tables text[] := ARRAY['tenants','users','sessions','login_attempts','jobs','outbox_events','inbox_receipts','dead_letters','memberships','schema_migrations','password_resets','mfa_challenges','webhook_inbox','portal_sessions','provider_accounts'];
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
  -- Nhật ký và chứng cứ append-only: runtime role không UPDATE/DELETE (đặc tả mục 17)
  REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM taki_app;
  IF to_regclass('public.approval_decisions') IS NOT NULL THEN EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON approval_decisions FROM taki_app'; END IF;
  IF to_regclass('public.order_versions') IS NOT NULL THEN EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON order_versions FROM taki_app'; END IF;
  IF to_regclass('public.order_source_receipts') IS NOT NULL THEN EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON order_source_receipts FROM taki_app'; END IF;
  IF to_regclass('public.signature_events') IS NOT NULL THEN EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON signature_events FROM taki_app'; END IF;
  IF to_regclass('public.transaction_evidence') IS NOT NULL THEN EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON transaction_evidence FROM taki_app'; END IF;
  IF to_regclass('public.allocations') IS NOT NULL THEN EXECUTE 'REVOKE DELETE, TRUNCATE ON allocations FROM taki_app'; END IF;
  IF to_regclass('public.receipts') IS NOT NULL THEN EXECUTE 'REVOKE DELETE, TRUNCATE ON receipts FROM taki_app'; END IF;
  IF to_regclass('public.refund_requests') IS NOT NULL THEN EXECUTE 'REVOKE DELETE, TRUNCATE ON refund_requests FROM taki_app'; END IF;
END $$;

CREATE TABLE tenants (
  id text PRIMARY KEY,
  name text NOT NULL,
  short_name text NOT NULL,
  slug text NOT NULL UNIQUE,
  email_domain text,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleting')),
  is_demo boolean NOT NULL DEFAULT true,
  -- Cấu hình: edit_window_minutes, max_file_mb, scanner_online, external_share_allowed, mfa_required, block_anomalous_login,
  -- mention_all_limit_per_hour, culture_values[], sso {enabled, provider}
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1
);

CREATE TABLE users (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  password_hash text,
  mfa_enabled boolean NOT NULL DEFAULT false,
  is_service boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Phiên: gắn doanh nghiệp đang chọn, thiết bị; thu hồi có hiệu lực ngay request tiếp theo.
CREATE TABLE sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  tenant_id text REFERENCES tenants(id),
  mfa_verified_at timestamptz,
  device_label text,
  user_agent text,
  ip text,
  platform text,
  remember boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text
);
CREATE INDEX sessions_user_idx ON sessions (user_id, created_at DESC);

CREATE TABLE login_attempts (
  email_hash text NOT NULL,
  ip text,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX login_attempts_idx ON login_attempts (email_hash, occurred_at);

-- Thử thách MFA giữa bước mật khẩu và bước mã (không cấp phiên trước khi qua MFA).
CREATE TABLE mfa_challenges (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  tenant_id text,
  remember boolean NOT NULL DEFAULT false,
  attempts int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

-- Phục hồi tài khoản: lưu hash token, phản hồi giống nhau dù email có tồn tại hay không.
CREATE TABLE password_resets (
  id text PRIMARY KEY,
  user_id text REFERENCES users(id),
  email_hash text NOT NULL,
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

-- Membership: vai trò doanh nghiệp + hồ sơ thành viên (member_id) + hiệu lực. Khách có ngày hết hạn.
CREATE TABLE memberships (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  user_id text NOT NULL REFERENCES users(id),
  member_id text NOT NULL,
  roles text[] NOT NULL,
  kind text NOT NULL DEFAULT 'employee' CHECK (kind IN ('employee','guest')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','suspended','revoked')),
  valid_from date,
  valid_to date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, member_id)
);

-- Hàng đợi job (bảng hệ thống: worker lấy job xuyên tenant; mỗi job mang tenant_id, handler kiểm tra lại quyền).
CREATE TABLE jobs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text,
  queue text NOT NULL CHECK (queue IN ('notify','ai','report','maintenance','integration','import','outbox')),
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

-- Sự kiện domain (OrderConfirmed, ReceiptConfirmed, AllocationChanged...): envelope event_id, tenant_id, entity_id, aggregate_version, schema_version, correlation_id + payload tối thiểu.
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
  published_at timestamptz,
  attempts int NOT NULL DEFAULT 0,
  last_error text,
  next_attempt_at timestamptz,
  dead_at timestamptz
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

-- Nhật ký append-only (chống sửa): không chứa bí mật; có lý do, thiết bị/IP rút gọn, kết quả cho phép/từ chối.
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

-- Dừng tự động hoá/AI (nút Dừng): chặn lần chạy mới, không xoá kết quả đã ghi.
CREATE TABLE automation_freezes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  scope_type text NOT NULL CHECK (scope_type IN ('tenant','agent','rule')),
  scope_id text,
  reason text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  frozen_by text NOT NULL,
  frozen_at timestamptz NOT NULL,
  unfrozen_by text,
  unfrozen_at timestamptz,
  unfreeze_reason text
);
