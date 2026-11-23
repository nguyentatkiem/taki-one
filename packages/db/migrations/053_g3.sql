-- TAKI PEOPLE OS · migration 053 · nhóm G3: thư viện ca, xếp ca/đổi ca, ngoại lệ công, phép, OT, bảng công, khoá kỳ.
-- Chỉ THÊM bảng mới và cột nullable vào bảng lõi; không đổi dữ liệu xương sống.

-- ---------- cột bổ sung (nullable) ----------
ALTER TABLE time_exceptions ADD COLUMN IF NOT EXISTS resolved_by text;
ALTER TABLE time_exceptions ADD COLUMN IF NOT EXISTS resolution_kind text;
-- Phút OT rơi vào khung đêm (để tách night_regular của snapshot với OT đêm); null = 0 (dòng fixture cũ).
ALTER TABLE timesheet_days ADD COLUMN IF NOT EXISTS ot_night_minutes int;
-- Lý do tạo dòng (fixture, sửa công, log về muộn, tính lại kỳ...) để truy vết phiên bản.
ALTER TABLE timesheet_days ADD COLUMN IF NOT EXISTS calc_reason text;
-- Snapshot locked bị thay thế khi mở lại kỳ (dòng snapshot vẫn bất biến).
ALTER TABLE time_snapshots ADD COLUMN IF NOT EXISTS superseded_at timestamptz;
ALTER TABLE time_snapshots ADD COLUMN IF NOT EXISTS superseded_reason text;
ALTER TABLE overtime_requests ADD COLUMN IF NOT EXISTS night_minutes int;
ALTER TABLE overtime_requests ADD COLUMN IF NOT EXISTS escalation_reason text;
ALTER TABLE overtime_requests ADD COLUMN IF NOT EXISTS reconciled_at timestamptz;
ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS cancelled_reason text;

CREATE INDEX IF NOT EXISTS timesheet_days_cur_idx ON timesheet_days (tenant_id, time_period_id, employment_id, business_date, timesheet_version DESC);
CREATE INDEX IF NOT EXISTS time_exc_emp_idx ON time_exceptions (tenant_id, employment_id, business_date);
CREATE INDEX IF NOT EXISTS time_corr_emp_idx ON time_corrections (tenant_id, employment_id, business_date);
CREATE INDEX IF NOT EXISTS leave_req_emp_idx ON leave_requests (tenant_id, employment_id, start_at);
CREATE INDEX IF NOT EXISTS ot_req_emp_idx ON overtime_requests (tenant_id, employment_id, business_date);
CREATE INDEX IF NOT EXISTS time_adj_period_idx ON time_adjustments (tenant_id, source_period_id);

-- Bảng công hiện hành: mỗi (kỳ, người, ngày) lấy dòng có timesheet_version lớn nhất.
-- Tính lại chỉ ghi dòng mới cho ngày thay đổi (phiên bản thưa), các ngày khác giữ nguyên.
-- Lọc tenant tường minh + security_invoker (PG15+) để RLS của timesheet_days áp cho người gọi.
DO $g3$
DECLARE
  body text := 'SELECT DISTINCT ON (tenant_id, time_period_id, employment_id, business_date) * FROM timesheet_days '
            || 'WHERE tenant_id = current_setting(''app.tenant_id'', true) '
            || 'ORDER BY tenant_id, time_period_id, employment_id, business_date, timesheet_version DESC';
BEGIN
  IF current_setting('server_version_num')::int >= 150000 THEN
    EXECUTE 'CREATE OR REPLACE VIEW timesheet_days_current WITH (security_invoker = true) AS ' || body;
  ELSE
    EXECUTE 'CREATE OR REPLACE VIEW timesheet_days_current AS ' || body;
  END IF;
END
$g3$;

-- ---------- hồ sơ quy tắc công (tham số minh hoạ, có thể cấu hình) ----------
CREATE TABLE time_rule_profiles (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  min_rest_minutes int NOT NULL DEFAULT 720,
  max_daily_minutes int NOT NULL DEFAULT 720,
  ot_monthly_limit_minutes int,
  ot_yearly_limit_minutes int,
  employee_confirmation_required boolean NOT NULL DEFAULT false,
  night_start text NOT NULL DEFAULT '22:00',
  night_end text NOT NULL DEFAULT '06:00',
  verified boolean NOT NULL DEFAULT false,
  note text,
  valid_from date NOT NULL,
  valid_to date,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code, valid_from)
);

-- Nhu cầu phủ ca theo đơn vị/ca/kỹ năng; on_gap quyết định đổi ca làm thiếu người bị chặn hay chuyển duyệt (T039).
CREATE TABLE shift_coverage_requirements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  unit_id text NOT NULL,
  shift_code text NOT NULL,
  weekdays int[] NOT NULL DEFAULT ARRAY[1,2,3,4,5],
  required_count int NOT NULL CHECK (required_count > 0),
  skill_code text,
  on_gap text NOT NULL DEFAULT 'block' CHECK (on_gap IN ('block','escalate')),
  valid_from date NOT NULL,
  valid_to date,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- Kỹ năng có bằng chứng dùng cho xếp ca (không dùng thuộc tính nhạy cảm).
CREATE TABLE shift_skill_evidence (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  employment_id text NOT NULL,
  skill_code text NOT NULL,
  evidence text NOT NULL,
  valid_from date NOT NULL,
  valid_to date,
  verified_by text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, employment_id, skill_code, valid_from)
);

-- Kết quả mô phỏng lịch (trùng ca, nghỉ giữa ca, thiếu kỹ năng, coverage) theo phiên bản roster.
CREATE TABLE roster_simulations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  roster_version_id text NOT NULL,
  roster_row_version int NOT NULL,
  input_hash text NOT NULL,
  blocker_count int NOT NULL,
  warning_count int NOT NULL,
  result jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, roster_version_id) REFERENCES roster_versions (tenant_id, id)
);

-- Đổi ca: người đề nghị, người nhận, người quản lý; lịch hiệu lực từ ngày đổi.
CREATE TABLE shift_swap_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  unit_id text NOT NULL,
  roster_version_id text NOT NULL,
  business_date date NOT NULL,
  from_employment_id text NOT NULL,
  from_assignment_id text NOT NULL,
  to_employment_id text NOT NULL,
  to_assignment_id text,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','declined','pending_approval','approved','rejected','cancelled','applied')),
  checks jsonb NOT NULL DEFAULT '{}'::jsonb,
  coverage_gap boolean NOT NULL DEFAULT false,
  proposal_hash text NOT NULL,
  approval_id text,
  requested_by text NOT NULL,
  recipient_response text,
  responded_by text,
  responded_at timestamptz,
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, roster_version_id) REFERENCES roster_versions (tenant_id, id)
);

-- Xác nhận/phản hồi bảng công của nhân viên theo phiên bản (theo quy chế).
CREATE TABLE timesheet_confirmations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  time_period_id text NOT NULL,
  employment_id text NOT NULL,
  timesheet_version int NOT NULL,
  action text NOT NULL CHECK (action IN ('confirmed','disputed')),
  comment text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, time_period_id, employment_id, timesheet_version),
  FOREIGN KEY (tenant_id, time_period_id) REFERENCES time_periods (tenant_id, id)
);

-- Nhật ký vòng đời kỳ công: kiểm tra điều kiện, tính lại, khoá, mở lại (append-only).
CREATE TABLE time_period_log (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  time_period_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('preflight','recalculate','lock','reopen','review')),
  from_status text,
  to_status text,
  timesheet_version int,
  snapshot_id text,
  reason text,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, time_period_id) REFERENCES time_periods (tenant_id, id)
);
CREATE INDEX time_period_log_idx ON time_period_log (tenant_id, time_period_id, created_at);

-- Đối soát OT: đề nghị, duyệt, thực tế, được trả là các giá trị riêng (T046); vượt giới hạn → escalate, không xoá giờ (T047).
CREATE TABLE overtime_reconciliations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  overtime_request_id text NOT NULL,
  requested_minutes int NOT NULL,
  approved_minutes int,
  actual_minutes int NOT NULL,
  payable_minutes int NOT NULL,
  night_minutes int NOT NULL DEFAULT 0,
  interval_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  limit_minutes int,
  month_total_minutes int,
  limit_exceeded boolean NOT NULL DEFAULT false,
  outcome text NOT NULL CHECK (outcome IN ('reconciled','escalated','no_change')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE INDEX ot_recon_req_idx ON overtime_reconciliations (tenant_id, overtime_request_id, created_at);

SELECT taki_enable_rls();
