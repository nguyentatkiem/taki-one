-- migration 002 · tổ chức (đơn vị, thành viên), uỷ quyền, chính sách phân loại, chính sách duyệt, thông báo, kết nối, xuất dữ liệu
-- Mọi bảng có tenant_id (RLS). People là nguồn chuẩn nhân sự ở bản thật; bảng members ở đây là bản đọc tối thiểu.

-- Đơn vị tổ chức: công ty → thương hiệu/đơn vị → phòng ban (phạm vi tổ chức của quyền và DNA).
CREATE TABLE org_units (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('company','brand','department','team')),
  parent_id text REFERENCES org_units(id),
  lead_member_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

CREATE TABLE members (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  full_name text NOT NULL,
  display_name text NOT NULL,
  email text NOT NULL,
  title text,
  org_unit_id text REFERENCES org_units(id),
  manager_id text,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  avatar_color text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','left')),
  search_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE INDEX members_org_idx ON members (tenant_id, org_unit_id);

-- Uỷ quyền duyệt có phạm vi (loại tài liệu, không gian) và thời hạn; không suy ra từ chức danh (đặc tả mục 5).
CREATE TABLE delegations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  from_member_id text NOT NULL REFERENCES members(id),
  to_member_id text NOT NULL REFERENCES members(id),
  actions text[] NOT NULL,
  document_types text[],
  space_ids text[],
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by text,
  CHECK (ends_at > starts_at),
  CHECK (from_member_id <> to_member_id)
);

-- Chính sách theo mức phân loại: tên mức KHÔNG tự tạo quyền; policy quy định tải, chia sẻ, AI, lưu trữ (đặc tả mục 3).
CREATE TABLE classification_policies (
  tenant_id text NOT NULL REFERENCES tenants(id),
  level text NOT NULL CHECK (level IN ('public','internal','restricted','secret')),
  label text NOT NULL,
  rank int NOT NULL,
  ai_allowed boolean NOT NULL,
  download_allowed boolean NOT NULL,
  export_requires_grant boolean NOT NULL DEFAULT true,
  external_share_allowed boolean NOT NULL DEFAULT false,
  requires_document_grant boolean NOT NULL DEFAULT false,
  requires_member_grant boolean NOT NULL DEFAULT false,
  link_ttl_seconds int NOT NULL DEFAULT 300,
  offline_cache_allowed boolean NOT NULL DEFAULT false,
  retention_note text NOT NULL,
  policy_version int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, level)
);

-- Chính sách duyệt theo loại tài liệu: tách tác giả, số người duyệt, vai trò được duyệt (cấu hình, không hard-code).
CREATE TABLE approval_policies (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_type text NOT NULL,
  require_separate_author boolean NOT NULL DEFAULT true,
  min_reviewers int NOT NULL DEFAULT 1,
  reviewer_roles text[] NOT NULL,
  require_step_up boolean NOT NULL DEFAULT false,
  review_cycle_days int,
  review_block_when_overdue boolean NOT NULL DEFAULT false,
  material_change_requires_reread boolean NOT NULL DEFAULT true,
  policy_version int NOT NULL DEFAULT 1,
  description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, document_type)
);

-- Epoch quyền: mọi thay đổi ACL/thu hồi/membership tăng epoch → cache context/answer theo epoch cũ vô hiệu (đặc tả mục 14).
CREATE TABLE acl_epochs (
  tenant_id text PRIMARY KEY REFERENCES tenants(id),
  epoch bigint NOT NULL DEFAULT 1,
  changed_at timestamptz NOT NULL DEFAULT now(),
  reason text
);

-- Cờ vận hành (runbook): tắt AI retrieval, dừng connector, đóng traffic khi khôi phục.
CREATE TABLE service_flags (
  tenant_id text NOT NULL REFERENCES tenants(id),
  key text NOT NULL CHECK (key IN ('ai_retrieval','connectors','traffic','exports')),
  enabled boolean NOT NULL DEFAULT true,
  reason text,
  changed_by text,
  changed_at timestamptz,
  PRIMARY KEY (tenant_id, key)
);

CREATE TABLE notifications (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL REFERENCES members(id),
  category text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  body text,
  link text,
  object_type text,
  object_id text,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  dedupe_key text,
  actor_member_id text,
  read_at timestamptz,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, member_id, dedupe_key)
);
CREATE INDEX notifications_member_idx ON notifications (tenant_id, member_id, read_at, created_at DESC);

-- Kết nối (M32): nguồn tài liệu, Workspace, CRM/App 05, People, LMS, Agent Runtime. Chưa cấu hình = not_connected.
CREATE TABLE integrations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('drive','sharepoint','web','workspace','crm','app05','people','lms','agent_runtime','transcript')),
  name text NOT NULL,
  direction text NOT NULL,
  purpose text NOT NULL,
  status text NOT NULL CHECK (status IN ('not_connected','sandbox','connected','degraded','error','paused')),
  provider_name text,
  secret_ref text,
  sandbox_enabled boolean NOT NULL DEFAULT true,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  simulate jsonb NOT NULL DEFAULT '{}'::jsonb,
  watermark text,
  last_success_at timestamptz,
  last_error text,
  owner_member_id text,
  note text,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, kind)
);

CREATE TABLE connector_calls (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  connector text NOT NULL,
  operation text NOT NULL,
  request_key text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('ok','timeout','error','lookup_found','lookup_not_found','blocked')),
  external_id text,
  error text,
  actor_id text,
  created_at timestamptz NOT NULL
);
CREATE INDEX connector_calls_idx ON connector_calls (tenant_id, connector, created_at DESC);

-- "Hệ thống bên ngoài" mô phỏng (Workspace task, CRM activity, LMS): idempotent theo request_key như nhà cung cấp chống trùng.
CREATE TABLE sandbox_external (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  connector text NOT NULL,
  operation text NOT NULL,
  request_key text NOT NULL,
  external_id text NOT NULL,
  state text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (connector, request_key)
);

CREATE TABLE exports (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL,
  filters jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','ready','denied','expired','failed','revoked')),
  row_count int,
  object_key text,
  source_versions text[] NOT NULL DEFAULT '{}',
  requested_by text NOT NULL,
  denied_reason text,
  created_at timestamptz NOT NULL,
  expires_at timestamptz,
  downloaded_at timestamptz
);

-- Sự kiện đến từ CRM/Workspace/People/Drive (mô phỏng): inbox lưu TRƯỚC khi ACK, dedup theo (provider, event_id) (đặc tả mục 13).
CREATE TABLE webhook_inbox (
  id text PRIMARY KEY,
  tenant_id text,
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  merchant_account text,
  signature_ok boolean NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('received','processed','rejected','failed','dead')),
  outcome text,
  error text,
  attempts int NOT NULL DEFAULT 0,
  received_at timestamptz NOT NULL,
  processed_at timestamptz,
  UNIQUE (provider, event_id)
);

-- Tài khoản nguồn sự kiện → doanh nghiệp (bảng hệ thống).
CREATE TABLE provider_accounts (
  provider text NOT NULL,
  merchant_account text NOT NULL,
  tenant_id text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  PRIMARY KEY (provider, merchant_account)
);
