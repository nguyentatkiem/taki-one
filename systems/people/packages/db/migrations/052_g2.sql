-- TAKI PEOPLE OS · migration 052 · nhóm G2: cổng nhân viên (S09), hộp phê duyệt (S10), tổng quan chấm công (S11),
-- nhật ký log gốc (S12), chấm công di động (S15) và nhận log thiết bị.
-- Log gốc attendance_events vẫn append-only (migration 003); các bảng dưới đây chỉ ghi bằng chứng, yêu cầu và vết đối soát.

-- Yêu cầu sửa hồ sơ do nhân viên gửi (approval kind profile_change). Giá trị mới chỉ áp vào persons khi HR duyệt.
CREATE TABLE profile_change_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  person_id text NOT NULL,
  field text NOT NULL CHECK (field IN ('preferred_name','phone','personal_email','address')),
  old_value_masked text,
  new_value text NOT NULL,
  new_value_masked text NOT NULL,
  reason text NOT NULL,
  person_version int NOT NULL,
  proposal_hash text NOT NULL,
  approval_id text,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','applied','rejected','cancelled')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id)
);
CREATE INDEX profile_change_emp_idx ON profile_change_requests (tenant_id, employment_id, status);

-- Đổi tài khoản nhận lương (approval kind beneficiary_change, P06): step-up bắt buộc, chỉ lưu token + 4 số cuối.
CREATE TABLE beneficiary_change_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  beneficiary_version_id text NOT NULL,
  previous_version_id text,
  bank_code text NOT NULL,
  bank_name text NOT NULL,
  account_last4 text NOT NULL,
  holder_name_masked text NOT NULL,
  reason text NOT NULL,
  proposal_hash text NOT NULL,
  approval_id text,
  status text NOT NULL DEFAULT 'pending_verification' CHECK (status IN ('pending_verification','applied','rejected','cancelled')),
  step_up_verified_at timestamptz NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id),
  FOREIGN KEY (tenant_id, beneficiary_version_id) REFERENCES beneficiary_versions (tenant_id, id)
);
CREATE INDEX beneficiary_change_emp_idx ON beneficiary_change_requests (tenant_id, employment_id, status);

-- Bằng chứng của lần chấm công di động: kết quả vùng do server tính (không tin cờ client, T036),
-- trạng thái xác minh (sai số lớn/từ chối GPS/ngoại tuyến → cần giải trình, không kết luận gian lận, T010).
CREATE TABLE clock_event_proofs (
  event_id text PRIMARY KEY REFERENCES attendance_events (id),
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  site_id text,
  source text NOT NULL,
  proof_state text NOT NULL CHECK (proof_state IN ('verified','needs_review','explanation_submitted','explanation_accepted','explanation_rejected')),
  geofence_result text NOT NULL CHECK (geofence_result IN ('inside','outside','uncertain','not_collected')),
  location_status text NOT NULL CHECK (location_status IN ('granted','denied','unavailable','not_requested')),
  distance_m numeric(10,1),
  accuracy_m numeric(8,1),
  radius_m int,
  accuracy_threshold_m int NOT NULL,
  offline boolean NOT NULL DEFAULT false,
  client_queued_at timestamptz,
  client_claim_inside boolean,
  review_reasons text[] NOT NULL DEFAULT ARRAY[]::text[],
  policy_version text NOT NULL,
  explanation_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, event_id)
);
CREATE INDEX clock_proof_emp_idx ON clock_event_proofs (tenant_id, employment_id, proof_state);

-- Giải trình chấm công của nhân viên (approval kind clock_explanation, quản lý trực tiếp xác nhận).
CREATE TABLE clock_explanations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  event_id text,
  business_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('location_unverified','offline','device_issue','other')),
  reason text NOT NULL,
  proposed_time timestamptz,
  proposal_hash text NOT NULL,
  approval_id text,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','accepted','rejected','withdrawn')),
  injection_flags text[] NOT NULL DEFAULT ARRAY[]::text[],
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id)
);
CREATE UNIQUE INDEX clock_expl_open_event_uq ON clock_explanations (tenant_id, event_id) WHERE status = 'submitted' AND event_id IS NOT NULL;

-- Khoá ký webhook thiết bị theo connector. secret_ref trỏ tới kho bí mật; demo dùng tham chiếu demo://, không lưu bí mật thô.
CREATE TABLE device_webhook_keys (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connector_id text NOT NULL,
  secret_ref text NOT NULL,
  key_version int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','rotated','revoked')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, connector_id) REFERENCES connectors (tenant_id, id)
);

-- Bộ nhớ thiết bị giả lập cho adapter mock (log thiết bị đã ghi nhưng chưa đẩy lên server). Chỉ dùng ở demo/test.
CREATE TABLE mock_device_buffer (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connector_id text NOT NULL,
  device_id text NOT NULL,
  device_event_id text NOT NULL,
  user_code text NOT NULL,
  occurred_at timestamptz NOT NULL,
  direction text NOT NULL CHECK (direction IN ('in','out','unknown')),
  raw text,
  UNIQUE (tenant_id, connector_id, device_event_id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id)
);

-- Lượt đồng bộ thiết bị (job 202): phát lại từ checkpoint có overlap, dedupe theo source_key (P01).
CREATE TABLE device_sync_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  connector_id text NOT NULL,
  device_id text,
  job_id text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','partial','failed','blocked','invalid_scope')),
  checkpoint_from text,
  checkpoint_to text,
  replay_from timestamptz,
  replay_to timestamptz,
  overlap_minutes int NOT NULL DEFAULT 30,
  fetched_count int NOT NULL DEFAULT 0,
  new_count int NOT NULL DEFAULT 0,
  duplicate_count int NOT NULL DEFAULT 0,
  unmapped_count int NOT NULL DEFAULT 0,
  device_results jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text,
  reason text,
  requested_by text NOT NULL,
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, connector_id) REFERENCES connectors (tenant_id, id)
);
CREATE INDEX device_sync_conn_idx ON device_sync_runs (tenant_id, connector_id, created_at DESC);

-- Phiên đối soát log gốc (log về muộn, cửa sổ thiết bị): ghi nhận phát hiện + liên kết điều chỉnh, không sửa log gốc.
CREATE TABLE event_reconciliations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('late_events','device_window')),
  device_id text,
  window_from date NOT NULL,
  window_to date NOT NULL,
  expected_count int,
  stats jsonb NOT NULL,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL CHECK (status IN ('matched','mismatch','needs_adjustment','reviewed')),
  reason text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- Mô hình hiệu chỉnh lệch giờ: thêm người đề xuất và lý do quyết định (tách người đề xuất/người duyệt).
ALTER TABLE clock_correction_models ADD COLUMN IF NOT EXISTS proposed_by text;
ALTER TABLE clock_correction_models ADD COLUMN IF NOT EXISTS decided_at timestamptz;
ALTER TABLE clock_correction_models ADD COLUMN IF NOT EXISTS decision_reason text;

CREATE INDEX IF NOT EXISTS attendance_entity_occ_idx ON attendance_events (tenant_id, legal_entity_id, occurred_at);
CREATE INDEX IF NOT EXISTS approval_entity_state_idx ON approval_requests (tenant_id, legal_entity_id, state);

SELECT taki_enable_rls();
