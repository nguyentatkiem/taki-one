-- TAKI PEOPLE OS · migration 054 · nhóm G4: chính sách lương, rule pack, kỳ tính, kiểm tra bảng lương, thuế/BH
-- Chỉ THÊM cột nullable vào bảng lõi; bảng mới có tenant_id + FK cặp (tenant_id, id).

-- Chính sách lương: lý do khi chia ngày cố định, công thức DSL giới hạn (chỉ mô tả, engine không thực thi mã), mốc duyệt.
ALTER TABLE pay_policies ADD COLUMN IF NOT EXISTS divisor_reason text;
ALTER TABLE pay_policies ADD COLUMN IF NOT EXISTS formula_ast jsonb;
ALTER TABLE pay_policies ADD COLUMN IF NOT EXISTS base_policy_id text;
ALTER TABLE pay_policies ADD COLUMN IF NOT EXISTS approved_at timestamptz;

-- Rule pack: phiên bản gốc, ghi chú thay đổi, ngày kích hoạt dự kiến (kích hoạt theo ngày, không hồi tố kỳ đã khoá).
ALTER TABLE rule_packs ADD COLUMN IF NOT EXISTS base_pack_id text;
ALTER TABLE rule_packs ADD COLUMN IF NOT EXISTS change_note text;
ALTER TABLE rule_packs ADD COLUMN IF NOT EXISTS activate_from date;

-- Kỳ lương: mỗi dòng là một phiên bản (tính lại → dòng mới, dòng cũ superseded_by); lý do lỗi; job tính.
ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS supersedes_id text;
ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS calc_job_id text;
ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS failure_reason text;

-- Vấn đề bảng lương: người được giao xử lý, giá trị kỳ vọng/thực tế, bằng chứng.
ALTER TABLE payroll_issues ADD COLUMN IF NOT EXISTS assigned_to text;
ALTER TABLE payroll_issues ADD COLUMN IF NOT EXISTS expected text;
ALTER TABLE payroll_issues ADD COLUMN IF NOT EXISTS actual text;
ALTER TABLE payroll_issues ADD COLUMN IF NOT EXISTS evidence jsonb;

-- Điều chỉnh: pháp nhân, dòng gốc, approval đang chờ, tổng delta theo engine.
ALTER TABLE payroll_adjustments ADD COLUMN IF NOT EXISTS legal_entity_id text;
ALTER TABLE payroll_adjustments ADD COLUMN IF NOT EXISTS source_calculation_id text;
ALTER TABLE payroll_adjustments ADD COLUMN IF NOT EXISTS approval_id text;
ALTER TABLE payroll_adjustments ADD COLUMN IF NOT EXISTS delta_totals jsonb;

-- Tờ khai nháp: phiên bản schema, người/thời điểm xuất, đối soát.
ALTER TABLE filing_drafts ADD COLUMN IF NOT EXISTS schema_version text;
ALTER TABLE filing_drafts ADD COLUMN IF NOT EXISTS exported_at timestamptz;
ALTER TABLE filing_drafts ADD COLUMN IF NOT EXISTS exported_by text;
ALTER TABLE filing_drafts ADD COLUMN IF NOT EXISTS reconciled_at timestamptz;
ALTER TABLE filing_drafts ADD COLUMN IF NOT EXISTS line_count int;

-- Người phụ thuộc: người tạo, người quyết định, ghi chú chứng cứ.
ALTER TABLE dependent_registrations ADD COLUMN IF NOT EXISTS evidence_note text;
ALTER TABLE dependent_registrations ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE dependent_registrations ADD COLUMN IF NOT EXISTS decided_by text;

-- Hồ sơ thuế/BH: người tạo revision (bản mới thay vì sửa tại chỗ để replay đúng).
ALTER TABLE statutory_profiles ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE statutory_profiles ADD COLUMN IF NOT EXISTS supersedes_id text;

-- Đầu vào engine nguyên văn của từng phép tính (replay T060): chỉ đọc qua server, không gửi cho vai trò không xem lương.
CREATE TABLE payroll_calc_inputs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  calculation_id text NOT NULL,
  input jsonb NOT NULL,
  input_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, calculation_id),
  FOREIGN KEY (tenant_id, calculation_id) REFERENCES payroll_calculations (tenant_id, id)
);

-- Chạy thử chính sách trên mẫu (không áp dụng): so sánh hai policy bằng engine, có golden case.
CREATE TABLE pay_policy_tests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  policy_ids text[] NOT NULL,
  period text NOT NULL,
  sample jsonb NOT NULL,
  results jsonb NOT NULL,
  golden_passed int NOT NULL DEFAULT 0,
  golden_failed int NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE INDEX pay_policy_tests_idx ON pay_policy_tests (tenant_id, legal_entity_id, created_at);

-- Kết quả validate rule pack (regression cases chạy bằng engine + kiểm tra đủ nguồn/đối tượng).
CREATE TABLE rule_pack_validations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  rule_pack_id text NOT NULL,
  revision int NOT NULL,
  cases jsonb NOT NULL,
  passed int NOT NULL,
  failed int NOT NULL,
  completeness jsonb NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('validated','needs_review','informational')),
  ran_by text NOT NULL,
  ran_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, rule_pack_id) REFERENCES rule_packs (tenant_id, id)
);
CREATE INDEX rule_pack_validations_idx ON rule_pack_validations (tenant_id, rule_pack_id, ran_at);

-- Lần chạy kiểm tra bảng lương (S25): tóm tắt các check, gắn run_hash đã kiểm.
CREATE TABLE payroll_validation_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  run_version int NOT NULL,
  run_hash text,
  checks jsonb NOT NULL,
  blockers int NOT NULL DEFAULT 0,
  warnings int NOT NULL DEFAULT 0,
  ran_by text NOT NULL,
  ran_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES payroll_runs (tenant_id, id)
);
CREATE INDEX payroll_validation_runs_idx ON payroll_validation_runs (tenant_id, run_id, ran_at);

-- Chạy song song với hệ thống cũ (T120): nhập số liệu cũ theo người/thành phần, so với run, có sổ ngoại lệ và ký xác nhận.
CREATE TABLE parallel_run_imports (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  run_id text NOT NULL,
  legacy_system text NOT NULL,
  file_name text NOT NULL,
  file_hash text NOT NULL,
  tolerance numeric(20,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'compared' CHECK (status IN ('compared','signed_off')),
  total_rows int NOT NULL,
  error_rows int NOT NULL DEFAULT 0,
  errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  matched int NOT NULL,
  mismatched int NOT NULL,
  missing_in_new int NOT NULL,
  missing_in_legacy int NOT NULL,
  signed_off_by text,
  signed_off_at timestamptz,
  sign_off_note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES payroll_runs (tenant_id, id)
);

CREATE TABLE parallel_run_lines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  import_id text NOT NULL,
  employment_id text,
  employee_code text NOT NULL,
  component text NOT NULL,
  legacy_amount numeric(20,2),
  new_amount numeric(20,2),
  delta numeric(20,2),
  status text NOT NULL CHECK (status IN ('match','mismatch','missing_new','missing_legacy')),
  exception_note text,
  noted_by text,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, import_id) REFERENCES parallel_run_imports (tenant_id, id)
);
CREATE INDEX parallel_run_lines_idx ON parallel_run_lines (tenant_id, import_id);

-- Gross-up minh hoạ: lưu yêu cầu và kết quả/trace (không hội tụ cũng lưu, không trả số gần đúng).
CREATE TABLE gross_up_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  target_net numeric(20,2) NOT NULL,
  params jsonb NOT NULL,
  converged boolean NOT NULL,
  result jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- Đối soát tờ khai: biên nhận nhập từ cơ quan (accepted/rejected) và đối chiếu tổng; xuất tệp không đồng nghĩa đã nộp.
CREATE TABLE filing_reconciliations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  filing_draft_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('record_receipt','reconcile')),
  outcome text NOT NULL CHECK (outcome IN ('accepted','rejected','reconciled','mismatch')),
  receipt_ref text,
  evidence text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  decided_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, filing_draft_id) REFERENCES filing_drafts (tenant_id, id)
);

SELECT taki_enable_rls();
