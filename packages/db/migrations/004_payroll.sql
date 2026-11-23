-- TAKI PEOPLE OS · migration 004 · chính sách lương, rule pack, kỳ tính, phê duyệt, chi trả, phiếu lương

CREATE TABLE pay_groups (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  frequency text NOT NULL DEFAULT 'monthly',
  population_rule jsonb NOT NULL DEFAULT '{}'::jsonb,
  payment_day int NOT NULL DEFAULT 5,
  policy_id text,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, id)
);

CREATE TABLE pay_policies (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  revision int NOT NULL DEFAULT 1,
  strategy text NOT NULL CHECK (strategy IN ('monthly_calendar','monthly_fixed_divisor','hourly')),
  divisor_days numeric(6,2),
  minutes_per_day int NOT NULL DEFAULT 480,
  rounding jsonb NOT NULL,
  ot_base text NOT NULL DEFAULT 'base_only',
  component_catalog jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','validated','reviewed','active','retired')),
  approved_hash text,
  approved_by text,
  valid_from date NOT NULL,
  valid_to date,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code, revision)
);

-- Rule pack thuế/BH: dữ liệu versioned có nguồn, đối tượng, hiệu lực, người duyệt, regression cases.
-- verified = false → chặn live, chạy demo có nhãn (T055).
CREATE TABLE rule_packs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  jurisdiction text NOT NULL DEFAULT 'VN',
  code text NOT NULL,
  name text NOT NULL,
  revision int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','validated','reviewed','active','retired','needs_review')),
  verified boolean NOT NULL DEFAULT false,
  demo_only boolean NOT NULL DEFAULT true,
  effective_from date NOT NULL,
  effective_to date,
  basis text NOT NULL DEFAULT 'payment_date' CHECK (basis IN ('payment_date','earning_period')),
  data jsonb NOT NULL,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  subject_scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  regression_cases jsonb NOT NULL DEFAULT '[]'::jsonb,
  validation_result jsonb,
  created_by text NOT NULL,
  reviewed_by text,
  reviewed_at timestamptz,
  activated_by text,
  activated_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code, revision)
);

CREATE TABLE statutory_profiles (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  resident boolean NOT NULL DEFAULT true,
  dependants int NOT NULL DEFAULT 0,
  insurance_mode text NOT NULL DEFAULT 'rule_pack' CHECK (insurance_mode IN ('rule_pack','confirmed_amount','not_applicable')),
  insurance_base_override numeric(20,2),
  confirmed_ins_employee numeric(20,2),
  confirmed_ins_employer numeric(20,2),
  insurance_na_reason text,
  pit_mode text NOT NULL DEFAULT 'progressive' CHECK (pit_mode IN ('progressive','flat','none')),
  pit_flat_rate numeric(6,4),
  pit_none_reason text,
  tax_code_masked text,
  insurance_no_masked text,
  valid_from date NOT NULL,
  valid_to date,
  evidence text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','superseded','needs_review')),
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- Người phụ thuộc: token hoá, bị hạn chế; phát hiện trùng nội bộ, không tuyên bố đã kiểm tra toàn quốc.
CREATE TABLE dependent_registrations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  dependant_token text NOT NULL,
  dependant_label text NOT NULL,
  relation text NOT NULL,
  eligible_from text NOT NULL,
  eligible_to text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','rejected','ended')),
  evidence_file_id text,
  internal_duplicate boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE variable_pay_schemes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('kpi_bonus','commission','spot_bonus','retention')),
  revision int NOT NULL DEFAULT 1,
  rules jsonb NOT NULL,
  cap numeric(20,2),
  source text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','retired')),
  valid_from date NOT NULL,
  valid_to date,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- Khoản thu nhập biến đổi: earned → vested → approved → paid; hoàn/huỷ tham chiếu giao dịch gốc, không trừ hai lần.
CREATE TABLE earning_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  scheme_id text,
  period text NOT NULL,
  code text NOT NULL,
  label text NOT NULL,
  category text NOT NULL CHECK (category IN ('bonus','commission','reimbursement','deduction','advance_recovery','adjustment')),
  source_ref text NOT NULL,
  amount numeric(20,2) NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  state text NOT NULL DEFAULT 'earned' CHECK (state IN ('earned','vested','approved','paid','reversed','rejected')),
  taxable boolean NOT NULL DEFAULT true,
  insurable boolean NOT NULL DEFAULT false,
  attribution_version int NOT NULL DEFAULT 1,
  reverses_id text,
  approved_by text,
  approved_at timestamptz,
  payroll_run_id text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_ref, code, period)
);

CREATE TABLE payroll_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  pay_group_id text NOT NULL,
  period text NOT NULL,
  run_type text NOT NULL CHECK (run_type IN ('regular','off_cycle','adjustment','final_pay')),
  version int NOT NULL DEFAULT 1,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','calculating','calculated','failed','checked','approved','locked','cancelled')),
  earning_from date NOT NULL,
  earning_to date NOT NULL,
  payment_date date NOT NULL,
  time_snapshot_id text,
  time_snapshot_locked boolean NOT NULL DEFAULT false,
  policy_id text NOT NULL,
  rule_pack_ids text[] NOT NULL,
  population jsonb NOT NULL DEFAULT '[]'::jsonb,
  input_manifest jsonb NOT NULL DEFAULT '{}'::jsonb,
  input_hash text,
  run_hash text,
  beneficiary_hash text,
  totals jsonb,
  engine_version text,
  calc_mode text NOT NULL DEFAULT 'demo' CHECK (calc_mode IN ('demo','live')),
  superseded_by text,
  maker_id text NOT NULL,
  checker_id text,
  approver_id text,
  calculated_at timestamptz,
  checked_at timestamptz,
  approved_at timestamptz,
  locked_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, pay_group_id, period, run_type, version)
);

CREATE TABLE payroll_calculations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  employment_id text NOT NULL,
  employee_code text NOT NULL,
  input_hash text NOT NULL,
  output_hash text NOT NULL,
  engine_version text NOT NULL,
  input_manifest jsonb NOT NULL,
  totals jsonb NOT NULL,
  issues jsonb NOT NULL DEFAULT '[]'::jsonb,
  demo_unverified boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, run_id, employment_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES payroll_runs (tenant_id, id)
);

CREATE TABLE payroll_calc_lines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  calculation_id text NOT NULL,
  seq int NOT NULL,
  code text NOT NULL,
  label text NOT NULL,
  category text NOT NULL,
  amount numeric(20,2) NOT NULL,
  raw text NOT NULL,
  formula text NOT NULL,
  inputs jsonb NOT NULL,
  taxable boolean NOT NULL,
  insurable boolean NOT NULL,
  source_refs text[] NOT NULL,
  segment jsonb,
  FOREIGN KEY (tenant_id, calculation_id) REFERENCES payroll_calculations (tenant_id, id)
);
CREATE INDEX payroll_lines_calc_idx ON payroll_calc_lines (tenant_id, calculation_id, seq);

CREATE TABLE payroll_issues (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  calculation_id text,
  employment_id text,
  severity text NOT NULL CHECK (severity IN ('blocker','warning','info')),
  code text NOT NULL,
  message text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','accepted_with_reason')),
  waivable boolean NOT NULL DEFAULT false,
  resolution text,
  resolved_by text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- Điều chỉnh: chỉ delta, tham chiếu run gốc, không sửa run locked (T069, T070).
CREATE TABLE payroll_adjustments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  original_run_id text NOT NULL,
  target_run_id text,
  employment_id text NOT NULL,
  reason text NOT NULL,
  delta_lines jsonb NOT NULL,
  delta_net numeric(20,2) NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','checked','approved','linked_run','rejected')),
  source_ticket_id text,
  created_by text NOT NULL,
  checked_by text,
  approved_by text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- Hộp phê duyệt dùng chung: approval gắn subject_hash (+ beneficiary/totals hash), hạn, người được giao.
CREATE TABLE approval_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text,
  kind text NOT NULL,
  subject_type text NOT NULL,
  subject_id text NOT NULL,
  subject_version int NOT NULL DEFAULT 1,
  subject_hash text NOT NULL,
  beneficiary_hash text,
  totals_hash text,
  title text NOT NULL,
  summary text,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  requested_by text NOT NULL,
  requested_for_employment_id text,
  assignee_role text,
  assignee_id text,
  stage text NOT NULL DEFAULT 'approve',
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected','expired','invalidated','cancelled')),
  due_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE INDEX approval_req_idx ON approval_requests (tenant_id, state, kind);

CREATE TABLE approval_decisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  request_id text NOT NULL,
  decided_by text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  reason text,
  subject_hash text NOT NULL,
  delegated_from text,
  decided_at timestamptz NOT NULL,
  UNIQUE (tenant_id, request_id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES approval_requests (tenant_id, id)
);

-- Uỷ quyền có hạn; không vượt quyền người uỷ quyền; job kiểm tra lại khi chạy (T008).
CREATE TABLE delegations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  delegator_id text NOT NULL,
  delegate_id text NOT NULL,
  kinds text[] NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_to timestamptz NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','expired')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE payment_obligations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  calculation_id text,
  employment_id text NOT NULL,
  amount numeric(20,0) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'VND',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','settled','cancelled')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, run_id, employment_id)
);

CREATE TABLE payment_batches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  run_id text NOT NULL,
  title text NOT NULL,
  bank_schema text NOT NULL,
  file_id text,
  checksum text,
  line_count int NOT NULL,
  total_amount numeric(20,0) NOT NULL,
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','exported','partially_settled','settled','superseded','cancelled')),
  beneficiary_hash text NOT NULL,
  approval_id text,
  exported_by text,
  exported_at timestamptz,
  file_expires_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE payment_instructions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  batch_id text NOT NULL,
  obligation_id text NOT NULL,
  attempt_no int NOT NULL DEFAULT 1,
  previous_instruction_id text,
  employment_id text NOT NULL,
  amount numeric(20,0) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'VND',
  payment_ref text NOT NULL,
  beneficiary_version_id text NOT NULL,
  beneficiary_token text NOT NULL,
  state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared','exported','submitted','acknowledged','settled','failed','unknown','reconciling','needs_review','superseded','cancelled')),
  failure_reason text,
  settled_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, obligation_id, attempt_no),
  UNIQUE (tenant_id, payment_ref)
);

-- Quan sát ngân hàng (sao kê/webhook), append-only; external_ref duy nhất.
CREATE TABLE bank_observations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  import_id text,
  external_ref text NOT NULL,
  payment_ref text,
  amount numeric(20,0) NOT NULL,
  currency text NOT NULL,
  beneficiary_token text,
  beneficiary_name_masked text,
  observed_state text NOT NULL CHECK (observed_state IN ('settled','failed','acknowledged','pending')),
  observed_at timestamptz NOT NULL,
  raw_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, external_ref)
);

-- Một quan sát chỉ settle một nghĩa vụ (unique observation_id).
CREATE TABLE reconciliations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  instruction_id text NOT NULL,
  observation_id text,
  decision text NOT NULL CHECK (decision IN ('settled','failed','needs_review','still_unknown')),
  method text NOT NULL CHECK (method IN ('auto_exact','manual')),
  reason text NOT NULL,
  decided_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, observation_id)
);

CREATE TABLE payslips (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  calculation_id text NOT NULL,
  employment_id text NOT NULL,
  period text NOT NULL,
  version int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','viewed','superseded')),
  calc_hash text NOT NULL,
  published_at timestamptz,
  first_viewed_at timestamptz,
  superseded_by text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE payroll_tickets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  payslip_id text,
  line_code text,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting_employee','resolved','reopened','closed')),
  assigned_to text,
  resolution text,
  adjustment_id text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE filing_drafts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  kind text NOT NULL,
  period text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','exported','accepted','rejected','reconciled')),
  source_run_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  totals jsonb NOT NULL DEFAULT '{}'::jsonb,
  checksum text,
  file_id text,
  receipt_ref text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
