-- TAKI CRM & SALES OS · migration 002 · tổ chức bán hàng (đặc tả mục 2, 3, 6, 15)
-- Hệ thống nhân sự sở hữu danh tính nhân viên; CRM giữ bản tham chiếu (members) + phân công/quyền bán hàng.

-- Đội: sales B2C, sales B2B, marketing, CSKH, tài chính, kỹ thuật. Lịch làm việc dùng cho SLA (giờ làm, giờ nghỉ, ngày nghỉ, timezone IANA).
CREATE TABLE teams (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('sales_b2c','sales_b2b','marketing','cskh','finance','ops','management')),
  lead_member_id text,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  -- { days: [1..6], start: "08:30", end: "17:30", breaks: [{start,end}], holidays: [YYYY-MM-DD] }
  work_calendar jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Hồ sơ thành viên (tham chiếu từ hệ thống nhân sự). status: active | on_leave (đồng bộ nghỉ phép) | locked | left.
CREATE TABLE members (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  full_name text NOT NULL,
  display_name text NOT NULL,
  email text NOT NULL,
  phone text,
  title text,
  team_id text REFERENCES teams(id),
  manager_id text,
  kind text NOT NULL DEFAULT 'employee' CHECK (kind IN ('employee','guest')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','on_leave','locked','left')),
  hr_source_ref text,
  hr_synced_at timestamptz,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  avatar_color text,
  avatar_url text,
  -- Năng lực nhận lead (đã xác nhận bởi trưởng nhóm): hạn mức lead mở, sản phẩm, địa bàn
  accepts_leads boolean NOT NULL DEFAULT false,
  lead_capacity int NOT NULL DEFAULT 0,
  skills text[] NOT NULL DEFAULT '{}',
  regions text[] NOT NULL DEFAULT '{}',
  capacity_confirmed_by text,
  capacity_confirmed_at timestamptz,
  left_at timestamptz,
  search_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, email)
);
CREATE INDEX members_team_idx ON members (tenant_id, team_id);

-- Nghỉ phép đồng bộ từ nhân sự: trong khoảng này không nhận lead mới.
CREATE TABLE member_leaves (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL REFERENCES members(id),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  source text NOT NULL DEFAULT 'hr_sync',
  synced_at timestamptz NOT NULL
);

-- Thành viên thuộc nhiều đội (trưởng nhóm phụ trách đội nào thì thấy bản ghi của đội đó).
CREATE TABLE team_memberships (
  tenant_id text NOT NULL REFERENCES tenants(id),
  team_id text NOT NULL REFERENCES teams(id),
  member_id text NOT NULL REFERENCES members(id),
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('member','lead')),
  PRIMARY KEY (team_id, member_id)
);

-- Chia sẻ bản ghi (record ACL): cho một người hoặc một đội; có lý do, người cấp, hạn; thu hồi có hiệu lực ngay (AC20).
CREATE TABLE record_shares (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  object_type text NOT NULL CHECK (object_type IN ('lead','customer','opportunity')),
  object_id text NOT NULL,
  member_id text REFERENCES members(id),
  team_id text REFERENCES teams(id),
  access text NOT NULL DEFAULT 'read' CHECK (access IN ('read','edit')),
  reason text NOT NULL,
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL,
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by text,
  CHECK (member_id IS NOT NULL OR team_id IS NOT NULL)
);
CREATE INDEX record_shares_obj_idx ON record_shares (tenant_id, object_type, object_id);
CREATE INDEX record_shares_member_idx ON record_shares (tenant_id, member_id);

-- Thông báo trong ứng dụng (SLA, phê duyệt, bàn giao, AI). Gửi ra ngoài đi qua connector riêng.
CREATE TABLE notifications (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL REFERENCES members(id),
  kind text NOT NULL,
  title text NOT NULL,
  body text,
  link text,
  object_type text,
  object_id text,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','high')),
  dedupe_key text,
  read_at timestamptz,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, member_id, dedupe_key)
);
CREATE INDEX notifications_member_idx ON notifications (tenant_id, member_id, created_at DESC);

-- Bộ lọc lưu theo cá nhân hoặc dùng chung có quyền (đặc tả mục 4).
CREATE TABLE saved_filters (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL REFERENCES members(id),
  page text NOT NULL,
  name text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  shared_team_id text REFERENCES teams(id),
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Tiền tố mã hiển thị (LD-101, KH-001, OPP-102, Q-102…): cấp tăng dần theo doanh nghiệp, khoá dòng khi cấp.
CREATE TABLE code_sequences (
  tenant_id text NOT NULL REFERENCES tenants(id),
  prefix text NOT NULL,
  next_value int NOT NULL,
  PRIMARY KEY (tenant_id, prefix)
);
