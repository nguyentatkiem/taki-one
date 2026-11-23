-- TAKI PEOPLE OS · migration 002 · tổ chức và hồ sơ nhân sự có hiệu lực thời gian
-- Person tách khỏi Employment; lương, hợp đồng, vị trí, quản lý đều effective-dated, không có cột current_salary.

CREATE TABLE locations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  address text,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  geofence_lat numeric(9,6),
  geofence_lng numeric(9,6),
  geofence_radius_m int,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id)
);

-- Đơn vị: định danh ổn định; tên/cha/cost center/trưởng đơn vị ở bản hiệu lực (org_unit_revisions).
CREATE TABLE org_units (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('company','division','department','team','branch')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','planned')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id)
);

CREATE TABLE org_unit_revisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  unit_id text NOT NULL,
  parent_id text,
  name text NOT NULL,
  cost_center text,
  head_employment_id text,
  location_id text,
  valid_from date NOT NULL,
  valid_to date,
  org_version int NOT NULL DEFAULT 1,
  source_change_id text,
  recorded_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES org_units (tenant_id, id)
);
CREATE INDEX org_unit_rev_idx ON org_unit_revisions (tenant_id, unit_id, valid_from);

-- Phiên bản cây tổ chức của pháp nhân (commit thay đổi cần org_version hiện tại, conflict nếu cây đã đổi).
CREATE TABLE org_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  version_no int NOT NULL,
  effective_from date NOT NULL,
  approved_by text,
  approved_at timestamptz,
  change_id text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, legal_entity_id, version_no)
);

CREATE TABLE positions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  unit_id text NOT NULL,
  code text NOT NULL,
  title text NOT NULL,
  job_family text NOT NULL,
  grade text,
  headcount_budget int NOT NULL DEFAULT 1,
  fte_budget numeric(6,2) NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen','closed','planned')),
  valid_from date NOT NULL,
  valid_to date,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES org_units (tenant_id, id)
);

-- Person: không chứa lương; định danh nhạy cảm lưu dạng token + bản che.
CREATE TABLE persons (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  full_name text NOT NULL,
  preferred_name text,
  birth_date date,
  personal_email text,
  phone text,
  national_id_token text,
  national_id_masked text,
  address text,
  source text NOT NULL DEFAULT 'manual',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','merged','archived')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE employments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  person_id text NOT NULL,
  employee_code text NOT NULL,
  employment_type text NOT NULL CHECK (employment_type IN ('full_time','part_time','contractor','intern','collaborator')),
  work_status text NOT NULL DEFAULT 'official' CHECK (work_status IN ('probation','official','notice')),
  pay_group_id text,
  location_id text,
  work_email text,
  hire_date date NOT NULL,
  probation_end date,
  exit_date date,
  last_work_date date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('prehire','active','exiting','ended')),
  source text NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, employee_code),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id)
);
CREATE INDEX employments_person_idx ON employments (tenant_id, person_id);

-- Phân công: vị trí, đơn vị, quản lý trực tiếp, FTE, cost center theo hiệu lực.
CREATE TABLE assignments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  position_id text,
  unit_id text NOT NULL,
  manager_employment_id text,
  fte numeric(4,2) NOT NULL DEFAULT 1,
  cost_center text,
  valid_from date NOT NULL,
  valid_to date,
  source_change_id text,
  recorded_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES org_units (tenant_id, id)
);
CREATE INDEX assignments_emp_idx ON assignments (tenant_id, employment_id, valid_from);
CREATE INDEX assignments_unit_idx ON assignments (tenant_id, unit_id, valid_from);

-- Hợp đồng/phụ lục có revision; ký số chưa cấu hình thì chỉ draft/pending, không có signed (T021).
CREATE TABLE contract_revisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  contract_no text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('probation','fixed_term','indefinite','service','appendix')),
  revision int NOT NULL DEFAULT 1,
  parent_contract_id text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_signature','signed','active','superseded','terminated','cancelled')),
  effective_from date NOT NULL,
  effective_to date,
  signed_at timestamptz,
  signature_provider text,
  signature_ref text,
  signer_name text,
  document_file_id text,
  terms_hash text NOT NULL,
  terms_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id)
);

-- Cơ cấu thu nhập theo hiệu lực; bản active không được chồng khoảng (T018).
CREATE TABLE compensation_revisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  pay_basis text NOT NULL DEFAULT 'monthly' CHECK (pay_basis IN ('monthly','hourly')),
  base_amount numeric(20,2) NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  allowances jsonb NOT NULL DEFAULT '[]'::jsonb,
  valid_from date NOT NULL,
  valid_to date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved','active','superseded','rejected','cancelled')),
  reason text,
  contract_revision_id text,
  approval_hash text,
  approved_by text,
  approved_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id)
);
CREATE INDEX comp_emp_idx ON compensation_revisions (tenant_id, employment_id, valid_from);

-- Người nhận lương: token hoá, chỉ lưu 4 số cuối; không có số tài khoản thô trong DB nghiệp vụ hay event.
CREATE TABLE beneficiary_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  bank_code text NOT NULL,
  bank_name text NOT NULL,
  account_token text NOT NULL,
  account_last4 text NOT NULL,
  holder_name_masked text NOT NULL,
  valid_from date NOT NULL,
  valid_to date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('pending_verification','active','superseded','rejected')),
  verified_by text,
  verified_at timestamptz,
  change_request_id text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id)
);

CREATE TABLE personal_documents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  file_id text,
  classification text NOT NULL DEFAULT 'restricted',
  expires_on date,
  status text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid','expired','missing','pending_review')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id)
);
