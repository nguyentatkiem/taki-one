-- TAKI PEOPLE OS · migration 003 · ca, log công bất biến, phép ledger, OT, bảng công và snapshot khoá kỳ

CREATE TABLE holiday_calendars (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  year int NOT NULL,
  version int NOT NULL DEFAULT 1,
  source text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, id)
);

CREATE TABLE holidays (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  calendar_id text NOT NULL,
  date date NOT NULL,
  name text NOT NULL,
  paid boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id, calendar_id) REFERENCES holiday_calendars (tenant_id, id)
);

-- Mẫu ca có revision: khối giờ địa phương, break có/không trả, cửa sổ ghép, ca qua đêm.
CREATE TABLE shift_templates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  revision int NOT NULL DEFAULT 1,
  blocks jsonb NOT NULL,
  breaks jsonb NOT NULL DEFAULT '[]'::jsonb,
  window_before_min int NOT NULL DEFAULT 120,
  window_after_min int NOT NULL DEFAULT 240,
  max_interval_min int NOT NULL DEFAULT 960,
  grace_min int NOT NULL DEFAULT 5,
  cross_midnight boolean NOT NULL DEFAULT false,
  expected_minutes int NOT NULL,
  required_skills text[] NOT NULL DEFAULT ARRAY[]::text[],
  color text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','retired')),
  valid_from date NOT NULL,
  valid_to date,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code, revision)
);

CREATE TABLE devices (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  location_id text,
  connector_id text,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('fingerprint','face','card','qr','mobile','csv')),
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  direction_mode text NOT NULL DEFAULT 'explicit' CHECK (direction_mode IN ('explicit','unknown')),
  clock_drift_sec int NOT NULL DEFAULT 0,
  heartbeat_interval_min int NOT NULL DEFAULT 15,
  last_heartbeat_at timestamptz,
  last_event_at timestamptz,
  event_watermark timestamptz,
  status text NOT NULL DEFAULT 'online' CHECK (status IN ('online','offline','degraded','retired')),
  biometric_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE device_identity_maps (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  device_id text NOT NULL,
  device_user_code text NOT NULL,
  employment_id text NOT NULL,
  valid_from date NOT NULL,
  valid_to date,
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id)
);

-- Mô hình hiệu chỉnh lệch giờ thiết bị có version + bằng chứng; raw timestamp không bị sửa (T027).
CREATE TABLE clock_correction_models (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  device_id text NOT NULL,
  drift_seconds int NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_to timestamptz,
  evidence text NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','retired')),
  approved_by text,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL
);

-- Log chấm công gốc, append-only. Khoá nguồn duy nhất: source_key (connector + device_event_id, hoặc mobile + client_event_id).
CREATE TABLE attendance_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  source text NOT NULL CHECK (source IN ('device','mobile','qr','csv','correction')),
  source_key text NOT NULL,
  connector_id text,
  device_id text,
  device_event_id text,
  client_event_id text,
  employment_id text,
  device_user_code text,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  direction text NOT NULL CHECK (direction IN ('in','out','unknown')),
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  accuracy_m numeric(8,1),
  lat numeric(9,6),
  lng numeric(9,6),
  location_id text,
  geofence_result text CHECK (geofence_result IN ('inside','outside','uncertain','not_collected')),
  source_hash text NOT NULL,
  status text NOT NULL DEFAULT 'accepted' CHECK (status IN ('accepted','pending','rejected')),
  reject_reason text,
  batch_id text,
  correction_id text,
  UNIQUE (tenant_id, source_key)
);
CREATE INDEX attendance_emp_time_idx ON attendance_events (tenant_id, employment_id, occurred_at);
CREATE INDEX attendance_received_idx ON attendance_events (tenant_id, received_at);

CREATE TABLE roster_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  unit_id text NOT NULL,
  period_from date NOT NULL,
  period_to date NOT NULL,
  version_no int NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','superseded')),
  published_hash text,
  published_by text,
  published_at timestamptz,
  note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, unit_id, period_from, version_no)
);

CREATE TABLE shift_assignments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  roster_version_id text NOT NULL,
  employment_id text NOT NULL,
  business_date date NOT NULL,
  shift_template_id text NOT NULL,
  location_id text,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','swapped','cancelled')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, roster_version_id) REFERENCES roster_versions (tenant_id, id)
);
CREATE INDEX shift_assign_emp_idx ON shift_assignments (tenant_id, employment_id, business_date);

-- Khoảng làm đã ghép từ log (kết quả tính, có calc_version).
CREATE TABLE work_intervals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  business_date date NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  in_event_id text,
  out_event_id text,
  confidence text NOT NULL DEFAULT 'high' CHECK (confidence IN ('high','low')),
  calc_version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL
);
CREATE INDEX work_intervals_idx ON work_intervals (tenant_id, employment_id, business_date);

CREATE TABLE time_exceptions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  business_date date NOT NULL,
  category text NOT NULL,
  blocking boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','explained','resolved','dismissed')),
  impact_minutes int NOT NULL DEFAULT 0,
  event_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  detail text NOT NULL,
  owner_role text NOT NULL DEFAULT 'manager',
  assigned_to text,
  resolution text,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE INDEX time_exc_idx ON time_exceptions (tenant_id, status, business_date);

-- Sửa công: bản ghi mới có bằng chứng, approval gắn proposal_hash; log gốc giữ nguyên.
CREATE TABLE time_corrections (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  exception_id text,
  employment_id text NOT NULL,
  business_date date NOT NULL,
  proposed_start timestamptz,
  proposed_end timestamptz,
  reason text NOT NULL,
  evidence_file_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  proposal_hash text NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','reviewed','approved','applied','rejected','appealed','withdrawn')),
  impact_minutes int NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  reviewed_by text,
  approved_by text,
  approved_at timestamptz,
  rejected_reason text,
  applied_event_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE leave_types (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  paid boolean NOT NULL DEFAULT true,
  deducts_balance boolean NOT NULL DEFAULT true,
  accrual_minutes_per_month int NOT NULL DEFAULT 0,
  carryover_cap_minutes int,
  expiry_month_day text,
  requires_document boolean NOT NULL DEFAULT false,
  privacy_level text NOT NULL DEFAULT 'normal' CHECK (privacy_level IN ('normal','sensitive')),
  reserve_on_submit boolean NOT NULL DEFAULT true,
  revision int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code, revision)
);

CREATE TABLE leave_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  leave_type_id text NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  minutes int NOT NULL,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('draft','submitted','approved','rejected','cancelled')),
  reason_private text,
  revision int NOT NULL DEFAULT 1,
  approver_id text,
  decided_at timestamptz,
  decision_reason text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- Sổ phép append-only, khoá nguồn duy nhất chống ghi trùng (T042, T043).
CREATE TABLE leave_ledger (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  leave_type_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('opening','accrual','carryover','adjustment','taken','reserve','release','expire')),
  minutes int NOT NULL,
  source_type text NOT NULL,
  source_id text NOT NULL,
  operation text NOT NULL,
  revision int NOT NULL DEFAULT 1,
  effective_date date NOT NULL,
  note text,
  recorded_at timestamptz NOT NULL,
  UNIQUE (tenant_id, source_type, source_id, operation, revision)
);
CREATE INDEX leave_ledger_emp_idx ON leave_ledger (tenant_id, employment_id, leave_type_id);

-- OT: đề nghị, đồng ý, duyệt, thực tế, được trả là các giá trị riêng (T046).
CREATE TABLE overtime_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  business_date date NOT NULL,
  requested_start timestamptz NOT NULL,
  requested_end timestamptz NOT NULL,
  requested_minutes int NOT NULL,
  consent text NOT NULL DEFAULT 'given' CHECK (consent IN ('given','pending','declined','not_required')),
  approved_minutes int,
  actual_minutes int,
  payable_minutes int,
  day_type text NOT NULL DEFAULT 'weekday' CHECK (day_type IN ('weekday','weekend','holiday')),
  night boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','rejected','cancelled','reconciled','escalated')),
  reason text NOT NULL,
  approver_id text,
  decided_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- Công tác/làm từ xa là trạng thái công việc, không tự trừ phép (T048).
CREATE TABLE business_trips (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('business_trip','remote')),
  date_from date NOT NULL,
  date_to date NOT NULL,
  destination text,
  purpose text NOT NULL,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','rejected','cancelled')),
  approved_by text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- Kỳ công: cutoff khác thời điểm chốt; snapshot locked là nguồn duy nhất cho payroll live.
CREATE TABLE time_periods (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  period text NOT NULL,
  date_from date NOT NULL,
  date_to date NOT NULL,
  cutoff_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'collecting' CHECK (status IN ('collecting','calculated','reviewed','locked','reopened')),
  timesheet_version int NOT NULL DEFAULT 1,
  locked_at timestamptz,
  locked_by text,
  lock_hash text,
  snapshot_id text,
  event_watermark timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, period)
);

-- Bảng công theo ngày (phút gốc), theo phiên bản bảng công của kỳ.
CREATE TABLE timesheet_days (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  time_period_id text NOT NULL,
  timesheet_version int NOT NULL DEFAULT 1,
  employment_id text NOT NULL,
  business_date date NOT NULL,
  shift_template_id text,
  day_type text NOT NULL DEFAULT 'weekday' CHECK (day_type IN ('weekday','weekend','holiday')),
  status_code text NOT NULL,
  scheduled_minutes int NOT NULL DEFAULT 0,
  regular_minutes int NOT NULL DEFAULT 0,
  paid_leave_minutes int NOT NULL DEFAULT 0,
  unpaid_leave_minutes int NOT NULL DEFAULT 0,
  holiday_minutes int NOT NULL DEFAULT 0,
  night_minutes int NOT NULL DEFAULT 0,
  ot_actual_minutes int NOT NULL DEFAULT 0,
  ot_payable_minutes int NOT NULL DEFAULT 0,
  unresolved_minutes int NOT NULL DEFAULT 0,
  late_minutes int NOT NULL DEFAULT 0,
  early_out_minutes int NOT NULL DEFAULT 0,
  trip_kind text,
  segments jsonb NOT NULL DEFAULT '[]'::jsonb,
  exception_count int NOT NULL DEFAULT 0,
  calculated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, time_period_id, timesheet_version, employment_id, business_date)
);
CREATE INDEX timesheet_emp_idx ON timesheet_days (tenant_id, employment_id, business_date);

CREATE TABLE time_snapshots (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  time_period_id text NOT NULL,
  timesheet_version int NOT NULL,
  kind text NOT NULL CHECK (kind IN ('preview','locked')),
  lock_hash text NOT NULL,
  manifest jsonb NOT NULL,
  totals jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- Dòng snapshot bất biến theo người (payroll chỉ đọc bảng này).
CREATE TABLE time_snapshot_rows (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  snapshot_id text NOT NULL,
  employment_id text NOT NULL,
  standard_minutes int NOT NULL,
  scheduled_minutes int NOT NULL,
  regular_minutes int NOT NULL,
  paid_leave_minutes int NOT NULL,
  unpaid_leave_minutes int NOT NULL,
  holiday_minutes int NOT NULL,
  night_minutes int NOT NULL,
  ot_payable jsonb NOT NULL DEFAULT '[]'::jsonb,
  unresolved_minutes int NOT NULL,
  days jsonb NOT NULL,
  row_hash text NOT NULL,
  UNIQUE (tenant_id, snapshot_id, employment_id),
  FOREIGN KEY (tenant_id, snapshot_id) REFERENCES time_snapshots (tenant_id, id)
);

-- Phát sinh sau khoá kỳ: giữ kỳ gốc, tạo delta có lý do và kỳ xử lý (T033).
CREATE TABLE time_adjustments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  source_period_id text NOT NULL,
  target_period text NOT NULL,
  employment_id text NOT NULL,
  business_date date NOT NULL,
  delta jsonb NOT NULL,
  reason text NOT NULL,
  source_ref text,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','rejected','applied')),
  created_by text NOT NULL,
  approved_by text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
