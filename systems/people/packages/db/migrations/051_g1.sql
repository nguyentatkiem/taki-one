-- TAKI PEOPLE OS · migration 051 · nhóm G1: tổ chức, hồ sơ, tiếp nhận, hợp đồng, thu nhập, nghỉ việc (S02-S08)
-- Quy ước như lõi: id text opaque, tenant_id + FK composite giữ tenant, ngày nghiệp vụ date, thời điểm timestamptz UTC,
-- tiền numeric (API trả chuỗi decimal), version cho optimistic concurrency. Không có cột current_salary.

-- Đề xuất thay đổi tổ chức (S02): gắn org version lúc mô phỏng; duyệt riêng (org.propose / org.approve).
-- Áp dụng tạo bản hiệu lực mới (org_unit_revisions / assignments), không sửa hồi tố dữ liệu cũ.
CREATE TABLE org_changes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('create_unit','move_unit','rename_unit','change_head','transfer')),
  title text NOT NULL,
  payload jsonb NOT NULL,
  effective_from date NOT NULL,
  base_org_version int NOT NULL,
  impact jsonb NOT NULL DEFAULT '{}'::jsonb,
  proposal_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected','cancelled','stale')),
  approval_id text,
  reason text,
  applied_org_version int,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  decided_by text,
  decided_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id)
);
CREATE INDEX org_changes_entity_idx ON org_changes (tenant_id, legal_entity_id, created_at DESC);

-- Thay đổi hồ sơ có hiệu lực từ ngày (S04): phân công (đơn vị, vị trí, quản lý, FTE) hoặc liên hệ.
-- Không hồi tố vào kỳ đã khoá; before/after chỉ trả về theo quyền trường.
CREATE TABLE employee_changes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('assignment','contact')),
  effective_from date NOT NULL,
  before_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  after_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  impact jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied','scheduled','cancelled')),
  source_change_id text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id)
);
CREATE INDEX employee_changes_emp_idx ON employee_changes (tenant_id, employment_id, effective_from);

-- Ứng viên trùng hồ sơ (T014): không tự gộp người theo điện thoại/email; HR đối soát rồi quyết định.
CREATE TABLE duplicate_candidates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text,
  source text NOT NULL CHECK (source IN ('import','manual','scan')),
  import_batch_id text,
  row_no int,
  person_id text NOT NULL,
  other_person_id text,
  match_on text[] NOT NULL,
  incoming jsonb NOT NULL DEFAULT '{}'::jsonb,
  resolution text NOT NULL DEFAULT 'pending' CHECK (resolution IN ('pending','new_person','link_existing','skip','not_duplicate')),
  resolved_by text,
  resolved_at timestamptz,
  note text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id)
);
CREATE INDEX duplicate_candidates_batch_idx ON duplicate_candidates (tenant_id, import_batch_id);

-- Xuất danh sách nhân sự theo phạm vi (không lương): job 202, nội dung hết hạn, chỉ người tạo tải được.
CREATE TABLE employee_exports (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  scope_hash text NOT NULL,
  columns text[] NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','ready','failed','expired')),
  job_id text,
  row_count int,
  content text,
  checksum text,
  error text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- Tiếp nhận (S05): mẫu theo chức danh/địa điểm/loại HĐ có revision; checklist có owner + SLA + phụ thuộc.
CREATE TABLE onboarding_templates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  revision int NOT NULL DEFAULT 1,
  criteria jsonb NOT NULL DEFAULT '{}'::jsonb,
  tasks jsonb NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','retired')),
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id)
);

-- Hồ sơ tiếp nhận: trạng thái checklist và trạng thái thử việc độc lập (T022: xong checklist không tự chính thức).
CREATE TABLE onboarding_cases (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  template_id text NOT NULL,
  template_revision int NOT NULL,
  start_date date NOT NULL,
  probation_end date,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('draft','in_progress','completed','cancelled')),
  probation_status text NOT NULL DEFAULT 'not_started' CHECK (probation_status IN ('not_started','pending_review','submitted','confirmed','extended','not_passed')),
  probation_reviewer_id text,
  probation_review jsonb,
  probation_approval_id text,
  note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES onboarding_templates (tenant_id, id)
);
CREATE UNIQUE INDEX onboarding_case_open_idx ON onboarding_cases (tenant_id, employment_id) WHERE status IN ('draft','in_progress');

CREATE TABLE onboarding_tasks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  case_id text NOT NULL,
  key text NOT NULL,
  title text NOT NULL,
  description text,
  category text NOT NULL CHECK (category IN ('document','account','asset','policy','training','probation_review','other')),
  stage text NOT NULL CHECK (stage IN ('prepare','day1','week1','review')),
  owner_role text NOT NULL,
  owner_user_id text,
  due_date date NOT NULL,
  depends_on text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done','blocked','not_applicable')),
  completed_at timestamptz,
  completed_by text,
  note text,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, case_id, key),
  FOREIGN KEY (tenant_id, case_id) REFERENCES onboarding_cases (tenant_id, id)
);

-- Nghỉ việc (S08): ngày làm cuối, bàn giao, thu hồi quyền (trạng thái nhà cung cấp), tài sản, kỳ lương cuối, lưu trữ.
CREATE TABLE offboarding_cases (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  reason_kind text NOT NULL CHECK (reason_kind IN ('resignation','mutual','contract_end','termination','other')),
  reason_note text,
  notice_date date NOT NULL,
  last_work_date date NOT NULL,
  exit_date date NOT NULL,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('draft','in_progress','final_pay_pending','closed','cancelled')),
  final_run_id text,
  final_pay_hash text,
  approval_id text,
  retention_rule_id text NOT NULL DEFAULT 'ret_hr_standard',
  retention_plan jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id)
);
CREATE UNIQUE INDEX offboarding_case_open_idx ON offboarding_cases (tenant_id, employment_id) WHERE status IN ('draft','in_progress','final_pay_pending');

CREATE TABLE offboarding_tasks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  case_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('handover','asset','access','final_pay','document')),
  title text NOT NULL,
  scope_note text,
  owner_role text NOT NULL,
  owner_user_id text,
  receiver_employment_id text,
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done','disputed','not_applicable')),
  provider_state text NOT NULL DEFAULT 'not_applicable' CHECK (provider_state IN ('not_applicable','not_sent','sent','confirmed','failed')),
  provider_checked_at timestamptz,
  due_date date NOT NULL,
  completed_at timestamptz,
  completed_by text,
  note text,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES offboarding_cases (tenant_id, id)
);

-- Khoản quyết toán: khoản xác định tách khỏi khoản tranh chấp (T023); không giữ toàn bộ lương vì thiếu tài sản.
CREATE TABLE offboarding_settlement_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  case_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('salary','allowance','leave_payout','reimbursement','asset','advance_recovery','other')),
  label text NOT NULL,
  amount numeric(20,2) NOT NULL CHECK (amount >= 0),
  direction text NOT NULL CHECK (direction IN ('payable','deduction')),
  determination text NOT NULL CHECK (determination IN ('determined','disputed')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','withdrawn')),
  source_ref text,
  note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES offboarding_cases (tenant_id, id)
);

SELECT taki_enable_rls();
