-- TAKI CRM & SALES OS · migration 003 · lead, nhập liệu, chống trùng, khách hàng 360, quyền liên hệ (đặc tả mục 5, 6, 7, 8)

-- Khách hàng: định danh thống nhất tham chiếu cá nhân (contact) hoặc tổ chức (account). Một hồ sơ, nhiều cơ hội.
CREATE TABLE customers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('person','organization')),
  display_name text NOT NULL,
  contact_id text,
  account_id text,
  owner_id text REFERENCES members(id),
  team_id text REFERENCES teams(id),
  lifecycle text NOT NULL DEFAULT 'prospect' CHECK (lifecycle IN ('prospect','customer','former')),
  segment text,
  region text,
  tags text[] NOT NULL DEFAULT '{}',
  source_lead_id text,
  merged_into_id text,
  is_test boolean NOT NULL DEFAULT false,
  search_text text NOT NULL DEFAULT '',
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);
CREATE INDEX customers_owner_idx ON customers (tenant_id, owner_id);

-- Người liên hệ (con người). Điện thoại dùng chung (gia đình, tổng đài) đánh dấu phone_shared: không đủ để tự hợp nhất.
CREATE TABLE contacts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_id text REFERENCES customers(id),
  display_name text NOT NULL,
  email text,
  email_norm text,
  phone text,
  phone_norm text,
  phone_raw text,
  phone_shared boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  title text,
  city text,
  search_text text NOT NULL DEFAULT '',
  merged_into_id text,
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);
CREATE INDEX contacts_phone_idx ON contacts (tenant_id, phone_norm);
CREATE INDEX contacts_email_idx ON contacts (tenant_id, email_norm);

-- Doanh nghiệp (tổ chức): pháp nhân, ngành, quy mô, chi nhánh (parent_account_id).
CREATE TABLE accounts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_id text REFERENCES customers(id),
  legal_name text NOT NULL,
  short_name text,
  tax_code text,
  industry text,
  size_band text,
  website text,
  address text,
  parent_account_id text REFERENCES accounts(id),
  search_text text NOT NULL DEFAULT '',
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Quan hệ người - doanh nghiệp có thời hạn và vai trò mua hàng; một người thuộc nhiều doanh nghiệp không bị nhân bản danh tính.
CREATE TABLE account_contacts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  account_id text NOT NULL REFERENCES accounts(id),
  contact_id text NOT NULL REFERENCES contacts(id),
  role text NOT NULL CHECK (role IN ('decision_maker','influencer','champion','accountant','technical','user','other')),
  is_primary boolean NOT NULL DEFAULT false,
  valid_from date,
  valid_to date,
  note text,
  created_by text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);
CREATE INDEX account_contacts_idx ON account_contacts (tenant_id, account_id);

-- Lead: nguồn (source_system + external_id chống lặp sự kiện), liên hệ chuẩn hoá + gốc, chủ sở hữu, SLA (các mốc lưu riêng),
-- qualification theo B2C/B2B ("unknown" là hợp lệ), điểm có phiên bản + lý do, kết quả chuyển đổi (tối đa một), UTM gốc + chuẩn hoá.
CREATE TABLE leads (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('b2c','b2b')),
  full_name text,
  org_name text,
  title text,
  email text,
  email_norm text,
  phone text,
  phone_norm text,
  phone_raw text,
  region text,
  source text NOT NULL CHECK (source IN ('form','csv','manual','event','affiliate','connector','referral')),
  source_system text NOT NULL,
  external_id text,
  raw_source_ref text,
  captured_at timestamptz,
  received_at timestamptz NOT NULL,
  created_by text,
  import_batch_id text,
  need text,
  product_interest text,
  team_id text REFERENCES teams(id),
  owner_id text REFERENCES members(id),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('needs_info','new','assigned','verifying','qualified','converted','unqualified','nurturing','unreachable','merged')),
  status_reason text,
  queue_reason text,
  duty_member_id text,
  routing_rule_id text,
  -- Qualification: {goal, fit, schedule} B2C; {problem, decision_makers, scope, timing, budget} B2B. Giá trị "unknown" = chưa biết.
  qualification jsonb NOT NULL DEFAULT '{}'::jsonb,
  qualified_at timestamptz,
  qualified_by text,
  next_action text,
  next_action_due_at timestamptz,
  -- Điểm gợi ý (0-100 = mức ưu tiên, không phải xác suất mua)
  score int,
  score_fit int,
  score_engagement int,
  score_version int,
  score_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  score_missing jsonb NOT NULL DEFAULT '[]'::jsonb,
  scored_at timestamptz,
  engagement jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- SLA: hạn nhận + hạn liên hệ đầu theo lịch đội; các mốc lưu riêng
  assigned_at timestamptz,
  accept_due_at timestamptz,
  accepted_at timestamptz,
  first_attempt_due_at timestamptz,
  first_attempt_at timestamptz,
  first_connected_at timestamptz,
  sla_breached_at timestamptz,
  -- Kết quả chuyển đổi (nguyên tử, idempotent)
  converted_at timestamptz,
  converted_by text,
  converted_customer_id text,
  converted_contact_id text,
  converted_account_id text,
  converted_opportunity_id text,
  conversion_key text,
  merged_into_id text,
  is_test boolean NOT NULL DEFAULT false,
  utm jsonb NOT NULL DEFAULT '{}'::jsonb,
  utm_norm jsonb NOT NULL DEFAULT '{}'::jsonb,
  campaign_id text,
  first_touch jsonb,
  last_touch jsonb,
  search_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);
CREATE UNIQUE INDEX leads_source_event_uq ON leads (tenant_id, source_system, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX leads_conversion_key_uq ON leads (tenant_id, conversion_key) WHERE conversion_key IS NOT NULL;
CREATE INDEX leads_owner_idx ON leads (tenant_id, owner_id, status);
CREATE INDEX leads_phone_idx ON leads (tenant_id, phone_norm);
CREATE INDEX leads_email_idx ON leads (tenant_id, email_norm);

-- Lịch sử nhận sự kiện nguồn (AC01: form gửi lại 3 lần chỉ có một lead + một lịch sử nhận; lần lặp ghi duplicate_event).
CREATE TABLE lead_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  lead_id text REFERENCES leads(id),
  source_system text NOT NULL,
  external_id text,
  outcome text NOT NULL CHECK (outcome IN ('created','duplicate_event','queued_needs_info','rejected')),
  payload_ref text,
  payload_redacted jsonb,
  payload_expires_at timestamptz,
  received_at timestamptz NOT NULL,
  correlation_id text
);
CREATE INDEX lead_events_lead_idx ON lead_events (tenant_id, lead_id);

-- Lịch sử chủ sở hữu (append-only): báo cáo không quy kết quả lịch sử cho người mới.
CREATE TABLE lead_owner_history (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  lead_id text NOT NULL REFERENCES leads(id),
  kind text NOT NULL CHECK (kind IN ('routed','assigned','accepted','transferred','handover','queued','released')),
  from_owner_id text,
  to_owner_id text,
  reason text,
  rule_id text,
  changed_by text NOT NULL,
  changed_at timestamptz NOT NULL
);
CREATE INDEX lead_owner_history_idx ON lead_owner_history (tenant_id, lead_id, changed_at);

-- Quy tắc chia lead có thứ tự ưu tiên; con trỏ vòng xoay theo quy tắc. Đổi quy tắc có người duyệt, phiên bản, ngày hiệu lực.
CREATE TABLE routing_rules (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  priority int NOT NULL,
  active boolean NOT NULL DEFAULT true,
  -- { kind, product_ids[], regions[], sources[] }
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_team_id text NOT NULL REFERENCES teams(id),
  strategy text NOT NULL CHECK (strategy IN ('weighted_round_robin','least_loaded')),
  weights jsonb NOT NULL DEFAULT '{}'::jsonb,
  duty_member_id text REFERENCES members(id),
  accept_minutes int NOT NULL DEFAULT 15,
  first_contact_minutes int NOT NULL DEFAULT 30,
  keep_existing_relationship boolean NOT NULL DEFAULT true,
  cursor int NOT NULL DEFAULT 0,
  approved_by text,
  effective_from timestamptz,
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Nhập CSV hai bước: preview (lưu từng dòng + lỗi + ứng viên trùng) → commit chỉ dòng hợp lệ được duyệt; chạy lại không nhân đôi.
CREATE TABLE import_batches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  file_name text NOT NULL,
  mime text,
  size_bytes int NOT NULL,
  content_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('previewed','committed','rejected','cancelled')),
  reject_reason text,
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  defaults jsonb NOT NULL DEFAULT '{}'::jsonb,
  total_rows int NOT NULL DEFAULT 0,
  valid_rows int NOT NULL DEFAULT 0,
  error_rows int NOT NULL DEFAULT 0,
  duplicate_rows int NOT NULL DEFAULT 0,
  committed_rows int NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  committed_by text,
  committed_at timestamptz,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE import_rows (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  batch_id text NOT NULL REFERENCES import_batches(id),
  row_no int NOT NULL,
  data jsonb NOT NULL,
  normalized jsonb,
  status text NOT NULL CHECK (status IN ('valid','error','duplicate','committed','skipped')),
  errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  duplicate_of jsonb,
  decision text NOT NULL DEFAULT 'include' CHECK (decision IN ('include','skip')),
  lead_id text,
  UNIQUE (batch_id, row_no)
);

-- Ứng viên trùng (chỉ gợi ý; hợp nhất cần quyền riêng + so sánh trường). Điện thoại dùng chung không tự hợp nhất (AC04).
CREATE TABLE duplicate_candidates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  object_type text NOT NULL CHECK (object_type IN ('lead','contact','customer')),
  a_id text NOT NULL,
  b_id text NOT NULL,
  match_on text NOT NULL CHECK (match_on IN ('phone','email','name_org')),
  confidence text NOT NULL CHECK (confidence IN ('high','medium','low')),
  shared_contact boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','merged','dismissed')),
  note text,
  created_at timestamptz NOT NULL,
  resolved_by text,
  resolved_at timestamptz,
  UNIQUE (tenant_id, object_type, a_id, b_id)
);

-- Hợp nhất: mapping ID cũ → ID chính + lựa chọn trường + số quan hệ bị ảnh hưởng. Không xoá giao dịch, đồng ý liên hệ, lịch sử chủ sở hữu.
CREATE TABLE merge_records (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  object_type text NOT NULL CHECK (object_type IN ('lead','contact','customer')),
  primary_id text NOT NULL,
  merged_id text NOT NULL,
  field_choices jsonb NOT NULL DEFAULT '{}'::jsonb,
  affected jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text NOT NULL,
  merged_by text NOT NULL,
  merged_at timestamptz NOT NULL,
  restored_by text,
  restored_at timestamptz,
  restore_reason text
);

-- Quy tắc điểm lead có phiên bản (draft → active → retired); không dùng thuộc tính nhạy cảm.
CREATE TABLE scoring_rule_sets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  version int NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','active','retired')),
  fit_max int NOT NULL DEFAULT 60,
  engagement_max int NOT NULL DEFAULT 40,
  rules jsonb NOT NULL,
  note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  approved_by text,
  activated_at timestamptz,
  UNIQUE (tenant_id, version)
);

-- Quyền liên hệ theo kênh + mục đích: trạng thái, nguồn xác nhận, văn bản phiên bản, thời điểm, rút lại. Giữ lịch sử (không ghi đè).
CREATE TABLE consents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_id text REFERENCES customers(id),
  contact_id text REFERENCES contacts(id),
  lead_id text REFERENCES leads(id),
  channel text NOT NULL CHECK (channel IN ('phone','sms','email','zalo','messenger')),
  purpose text NOT NULL CHECK (purpose IN ('marketing','transactional','care')),
  status text NOT NULL CHECK (status IN ('granted','denied','withdrawn','unknown')),
  source text NOT NULL,
  text_version text,
  recorded_at timestamptz NOT NULL,
  recorded_by text,
  revoked_at timestamptz,
  superseded_at timestamptz,
  note text
);
CREATE INDEX consents_customer_idx ON consents (tenant_id, customer_id);

-- Danh sách chặn liên hệ: cập nhật TRƯỚC khi lập/gửi việc mới; kiểm tra lại ngay trước gửi (AC17).
CREATE TABLE suppressions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_id text REFERENCES customers(id),
  contact_id text REFERENCES contacts(id),
  lead_id text REFERENCES leads(id),
  channel text,
  purpose text,
  reason text NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL,
  lifted_at timestamptz,
  lifted_by text
);
CREATE INDEX suppressions_customer_idx ON suppressions (tenant_id, customer_id);

-- Phân khúc khách hàng: tĩnh (danh sách) hoặc động (điều kiện AND/OR tính lại theo lịch). Số đủ điều kiện nhận tin kiểm tra riêng lúc gửi.
CREATE TABLE customer_segments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  description text,
  kind text NOT NULL CHECK (kind IN ('static','dynamic')),
  -- { op: "and"|"or", conditions: [{field, op, value}] }
  definition jsonb NOT NULL DEFAULT '{}'::jsonb,
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','team','tenant')),
  owner_id text NOT NULL REFERENCES members(id),
  team_id text REFERENCES teams(id),
  refresh_schedule text,
  match_count int,
  last_computed_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE segment_members (
  tenant_id text NOT NULL REFERENCES tenants(id),
  segment_id text NOT NULL REFERENCES customer_segments(id),
  customer_id text NOT NULL REFERENCES customers(id),
  added_at timestamptz NOT NULL,
  added_by text,
  PRIMARY KEY (segment_id, customer_id)
);

-- Yêu cầu xuất/sửa/xoá dữ liệu cá nhân: người chịu trách nhiệm, kiểm tra danh tính, quy tắc lưu giữ (không kết luận pháp lý).
CREATE TABLE data_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_id text REFERENCES customers(id),
  kind text NOT NULL CHECK (kind IN ('export','correct','delete')),
  status text NOT NULL CHECK (status IN ('open','in_progress','completed','rejected')),
  identity_verified boolean NOT NULL DEFAULT false,
  owner_id text REFERENCES members(id),
  requested_via text,
  note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  due_at timestamptz,
  closed_at timestamptz,
  version int NOT NULL DEFAULT 1
);
