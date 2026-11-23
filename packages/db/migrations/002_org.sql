-- migration 002 · tổ chức, pháp nhân, thành viên, uỷ quyền, chính sách duyệt, số chứng từ, thông báo
-- Mọi bảng có tenant_id (RLS). entity_id bất biến tách với mã hiển thị (code).

CREATE TABLE legal_entities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  short_name text NOT NULL,
  tax_code text,
  address text,
  currency text NOT NULL DEFAULT 'VND',
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  is_demo boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE teams (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'sales',
  lead_member_id text
);

-- Hồ sơ thành viên (danh tính từ People OS ở bản thật). legal_entity_ids NULL = mọi pháp nhân của tenant.
CREATE TABLE members (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  full_name text NOT NULL,
  display_name text NOT NULL,
  email text NOT NULL,
  title text,
  team_id text REFERENCES teams(id),
  manager_id text,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  avatar_color text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','left')),
  legal_entity_ids text[],
  search_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1
);
CREATE INDEX members_team_idx ON members (tenant_id, team_id);

-- Uỷ quyền có thời hạn, người thay thế, giới hạn tiền và phạm vi; thu hồi vô hiệu hoá ngay (đặc tả mục 2).
CREATE TABLE delegations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  from_member_id text NOT NULL REFERENCES members(id),
  to_member_id text NOT NULL REFERENCES members(id),
  object_types text[] NOT NULL,
  legal_entity_id text REFERENCES legal_entities(id),
  max_amount numeric(18,2),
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

-- Chính sách phê duyệt theo loại đối tượng, pháp nhân, khoảng tiền (M31). Thay đổi tạo version mới.
CREATE TABLE approval_policies (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  policy_set_version int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','pending_approval','active','superseded')),
  object_type text NOT NULL,
  legal_entity_id text REFERENCES legal_entities(id),
  min_amount numeric(18,2),
  max_amount numeric(18,2),
  approver_roles text[] NOT NULL,
  require_step_up boolean NOT NULL DEFAULT false,
  allow_self boolean NOT NULL DEFAULT false,
  separate_executor boolean NOT NULL DEFAULT false,
  description text NOT NULL,
  effective_from date NOT NULL,
  created_by text NOT NULL,
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX approval_policies_lookup ON approval_policies (tenant_id, object_type, status);

-- Số chứng từ theo pháp nhân + loại (không dùng max(id)+1): UPDATE ... RETURNING giữ khoá dòng.
CREATE TABLE doc_sequences (
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL,
  doc_type text NOT NULL,
  prefix text NOT NULL,
  next_value int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, legal_entity_id, doc_type)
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

-- Việc cần xử lý (M02/M33): hàng chờ theo vai trò hoặc người; hoàn thành việc KHÔNG tự xác nhận ký hay ghi nhận tiền.
CREATE TABLE work_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text,
  kind text NOT NULL,
  title text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  object_code text,
  order_id text,
  assignee_member_id text,
  assignee_role text,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  due_at timestamptz,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')),
  status_label text,
  link text,
  dedupe_key text NOT NULL,
  created_at timestamptz NOT NULL,
  done_at timestamptz,
  done_by text,
  UNIQUE (tenant_id, dedupe_key)
);
CREATE INDEX work_items_open_idx ON work_items (tenant_id, status, due_at);
