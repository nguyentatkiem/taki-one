-- migration 004 · DNA doanh nghiệp (8 trụ cột, kế thừa, mâu thuẫn), SOP (định nghĩa, lượt chạy ghim version, ngoại lệ, cải tiến),
-- đọc bắt buộc và đào tạo (view / acknowledgement / assessment là ba sự kiện khác nhau).

CREATE TABLE dna_pillars (
  tenant_id text NOT NULL REFERENCES tenants(id),
  key text NOT NULL,
  ordinal int NOT NULL,
  name text NOT NULL,
  subtitle text NOT NULL,
  owner_member_id text REFERENCES members(id),
  PRIMARY KEY (tenant_id, key)
);

-- Tầng kế thừa: công ty → thương hiệu/đơn vị → phòng ban → mục đích agent.
CREATE TABLE dna_layers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  level text NOT NULL CHECK (level IN ('company','brand','department','agent_purpose')),
  ordinal int NOT NULL,
  name text NOT NULL,
  org_unit_id text REFERENCES org_units(id),
  parent_layer_id text REFERENCES dna_layers(id),
  agent_id text
);

-- Schema trường DNA: trường nào cho bổ sung/ghi đè ở tầng dưới; luật cấm/bảo mật/giới hạn hành động KHÔNG được nới (AC21).
CREATE TABLE dna_fields (
  tenant_id text NOT NULL REFERENCES tenants(id),
  key text NOT NULL,
  pillar text NOT NULL,
  label text NOT NULL,
  override_mode text NOT NULL CHECK (override_mode IN ('locked','append','override')),
  is_prohibition boolean NOT NULL DEFAULT false,
  description text NOT NULL,
  PRIMARY KEY (tenant_id, key)
);

-- Tuyên bố DNA: câu khẳng định + phạm vi + nguồn + người xác nhận + ngày rà soát + trạng thái. Chưa xác nhận KHÔNG là nguồn chính thức.
CREATE TABLE dna_statements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  pillar text NOT NULL,
  field_key text,
  layer_id text REFERENCES dna_layers(id),
  claim text NOT NULL,
  scope_label text NOT NULL,
  language text NOT NULL DEFAULT 'vi',
  source_document_id text,
  source_version_id text,
  source_anchor_id text,
  source_label text,
  evidence text,
  classification text NOT NULL DEFAULT 'internal',
  owner_member_id text REFERENCES members(id),
  verified_by text,
  verified_at timestamptz,
  review_due_at date,
  status text NOT NULL CHECK (status IN ('draft','pending_verification','verified','conflict','retired','rejected')),
  origin text NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual','interview','ai_normalized','document')),
  supersedes_id text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  CHECK (status <> 'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND (source_version_id IS NOT NULL OR evidence IS NOT NULL)))
);

CREATE TABLE dna_questions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  pillar text NOT NULL,
  ordinal int NOT NULL,
  question text NOT NULL
);

-- Trả lời phỏng vấn chỉ là NHÁP có nguồn; không tự công bố lời nói cá nhân thành chính sách (AC20).
CREATE TABLE dna_answers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  question_id text NOT NULL REFERENCES dna_questions(id),
  answer text NOT NULL,
  evidence text,
  source_document_id text,
  source_version_id text,
  answered_by text NOT NULL,
  verifier_member_id text,
  status text NOT NULL CHECK (status IN ('draft','pending_verification','verified','rejected')),
  statement_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Ghi đè/bổ sung ở tầng dưới (chỉ trường cho phép); đề xuất ngoại lệ chờ người có thẩm quyền.
CREATE TABLE dna_overrides (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  layer_id text NOT NULL REFERENCES dna_layers(id),
  field_key text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('append','override')),
  value text NOT NULL,
  status text NOT NULL CHECK (status IN ('active','blocked','proposed_exception','approved_exception','rejected')),
  blocked_reason text,
  proposed_by text NOT NULL,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Mâu thuẫn nguồn (DNA hoặc tài liệu): giữ Conflict + chuyển owner; KHÔNG chọn theo độ mới (AC22).
CREATE TABLE knowledge_conflicts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  topic text NOT NULL,
  keywords text[] NOT NULL DEFAULT '{}',
  scope_label text NOT NULL,
  sources jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('open','resolved','dismissed')),
  owner_member_id text REFERENCES members(id),
  resolution text,
  resolved_by text,
  resolved_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- SOP definition bất biến khi hiện hành; gắn với document version chứa văn bản SOP.
CREATE TABLE sop_definitions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  version_label text NOT NULL,
  document_id text NOT NULL,
  version_id text NOT NULL,
  title text NOT NULL,
  purpose text NOT NULL,
  scope_label text NOT NULL,
  owner_member_id text REFERENCES members(id),
  trigger text NOT NULL,
  definition jsonb NOT NULL,
  definition_hash text NOT NULL,
  validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  sla_policy_ref text,
  state text NOT NULL CHECK (state IN ('draft','in_review','current','superseded','archived','revoked')),
  is_demo boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code, version_label),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, version_id) REFERENCES document_versions(tenant_id, id)
);

-- Lượt chạy GHIM sop_version_id + policy_version + danh sách bước lúc bắt đầu (AC24); idempotent theo key (retry → cùng run).
CREATE TABLE process_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  sop_definition_id text NOT NULL,
  pinned_definition jsonb NOT NULL,
  pinned_definition_hash text NOT NULL,
  policy_version text NOT NULL,
  trigger_ref text NOT NULL,
  idempotency_key text NOT NULL,
  state text NOT NULL CHECK (state IN ('created','running','waiting','completed','cancelled')),
  current_step_id text,
  outcome text,
  owner_member_id text REFERENCES members(id),
  inputs jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempts jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_demo boolean NOT NULL DEFAULT true,
  started_by text NOT NULL,
  started_at timestamptz NOT NULL,
  completed_at timestamptz,
  cancel_reason text,
  revision int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, sop_definition_id) REFERENCES sop_definitions(tenant_id, id)
);

-- Bước của lượt chạy: external_ref DUY NHẤT theo run/step (task Workspace, AC25); đủ bằng chứng mới complete (AC26).
CREATE TABLE step_executions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  run_id text NOT NULL,
  step_id text NOT NULL,
  attempt int NOT NULL DEFAULT 1,
  role_ref text NOT NULL,
  owner_member_id text REFERENCES members(id),
  state text NOT NULL CHECK (state IN ('pending','active','waiting','completed','skipped','cancelled')),
  checklist jsonb NOT NULL DEFAULT '{}'::jsonb,
  checklist_saved_at timestamptz,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  branch_taken text,
  result text,
  external_ref text NOT NULL,
  external_state text NOT NULL DEFAULT 'not_requested' CHECK (external_state IN ('not_requested','pending','unknown','accepted','completed','not_connected')),
  external_id text,
  revision int NOT NULL DEFAULT 1,
  started_at timestamptz,
  completed_at timestamptz,
  completed_by text,
  UNIQUE (tenant_id, external_ref),
  UNIQUE (run_id, step_id, attempt),
  FOREIGN KEY (tenant_id, run_id) REFERENCES process_runs(tenant_id, id)
);

CREATE TABLE step_evidence (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  run_id text NOT NULL,
  step_id text NOT NULL,
  evidence_key text NOT NULL,
  ref text NOT NULL,
  source_system text NOT NULL,
  is_simulated boolean NOT NULL DEFAULT true,
  added_by text NOT NULL,
  added_at timestamptz NOT NULL
);

-- Ngoại lệ ràng buộc run + step + thời hạn + người duyệt; KHÔNG sửa SOP chung hay run khác (AC27).
CREATE TABLE sop_exceptions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  run_id text NOT NULL,
  step_id text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  evidence text,
  risk text,
  valid_until timestamptz,
  approver_member_id text,
  status text NOT NULL CHECK (status IN ('open','approved','rejected','expired','closed')),
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Đề xuất cải tiến đi về nháp SOP mới qua biên soạn + duyệt.
CREATE TABLE sop_improvements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  sop_code text NOT NULL,
  title text NOT NULL,
  problem text NOT NULL,
  evidence text,
  risk text,
  target_version_id text,
  from_exception_id text,
  status text NOT NULL CHECK (status IN ('draft','pending_review','needs_evidence','accepted','rejected')),
  reviewer_member_id text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Đề xuất chuyển run sang version mới: bước đã xong, mapping bước còn lại, rủi ro, người duyệt (AC24).
CREATE TABLE run_migrations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  run_id text NOT NULL,
  from_definition_id text NOT NULL,
  to_definition_id text NOT NULL,
  completed_steps text[] NOT NULL,
  step_mapping jsonb NOT NULL,
  risk text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','approved','rejected','applied')),
  approval_id text,
  proposed_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code)
);

-- Đợt đọc gắn document_version_id; thay đổi trọng yếu tạo đợt mới (AC29).
CREATE TABLE reading_assignments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  document_id text NOT NULL,
  version_id text NOT NULL,
  title text NOT NULL,
  audience jsonb NOT NULL,
  mandatory boolean NOT NULL DEFAULT true,
  due_at timestamptz,
  requires_assessment boolean NOT NULL DEFAULT false,
  assessment_id text,
  supersedes_assignment_id text,
  reason text,
  lms_sync_state text NOT NULL DEFAULT 'not_connected' CHECK (lms_sync_state IN ('not_connected','pending','synced','error')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','closed','superseded')),
  is_demo boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, version_id) REFERENCES document_versions(tenant_id, id)
);

CREATE TABLE reading_targets (
  tenant_id text NOT NULL REFERENCES tenants(id),
  assignment_id text NOT NULL REFERENCES reading_assignments(id),
  member_id text NOT NULL REFERENCES members(id),
  state text NOT NULL DEFAULT 'assigned' CHECK (state IN ('assigned','acknowledged','removed')),
  added_at timestamptz NOT NULL,
  removed_reason text,
  PRIMARY KEY (assignment_id, member_id)
);

-- Xác nhận đã đọc: duy nhất theo đợt + người + version; KHÔNG bằng Đạt (AC28).
CREATE TABLE acknowledgements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  assignment_id text NOT NULL REFERENCES reading_assignments(id),
  member_id text NOT NULL REFERENCES members(id),
  version_id text NOT NULL,
  nonce text NOT NULL,
  channel text NOT NULL DEFAULT 'web',
  acknowledged_at timestamptz NOT NULL,
  UNIQUE (assignment_id, member_id, version_id)
);

-- Bài kiểm tra do người có thẩm quyền duyệt; AI chỉ gợi ý câu hỏi. Điểm đạt/số lần làm lại là cấu hình.
CREATE TABLE assessments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  version_id text NOT NULL,
  title text NOT NULL,
  questions jsonb NOT NULL,
  answer_key_version int NOT NULL DEFAULT 1,
  pass_score int NOT NULL,
  max_attempts int NOT NULL,
  approved_by text,
  approved_at timestamptz,
  state text NOT NULL CHECK (state IN ('draft','approved','retired')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code)
);

CREATE TABLE assessment_results (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  assessment_id text NOT NULL REFERENCES assessments(id),
  assignment_id text NOT NULL REFERENCES reading_assignments(id),
  member_id text NOT NULL REFERENCES members(id),
  version_id text NOT NULL,
  attempt int NOT NULL,
  score int NOT NULL,
  passed boolean NOT NULL,
  answer_key_version int NOT NULL,
  source text NOT NULL DEFAULT 'app06_quiz' CHECK (source IN ('app06_quiz','lms_verified')),
  submitted_at timestamptz NOT NULL,
  UNIQUE (assignment_id, member_id, attempt)
);

CREATE TABLE reading_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  assignment_id text NOT NULL,
  member_id text NOT NULL,
  event text NOT NULL CHECK (event IN ('assigned','reminded','acknowledged','assessment_passed','assessment_failed','removed','reassigned')),
  version_id text NOT NULL,
  note text,
  occurred_at timestamptz NOT NULL
);
