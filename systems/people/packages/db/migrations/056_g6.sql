-- TAKI PEOPLE OS · migration 056 · nhóm G6: OKR, KPI (bổ sung), check-in, đánh giá/360, hiệu chỉnh, khiếu nại, năng lực và phát triển
-- Bảng lõi metric_definitions/scorecards/scorecard_metrics/metric_observations (migration 005) chỉ THÊM cột nullable.
-- Lịch sử (phản hồi đánh giá, quyết định hiệu chỉnh, khiếu nại, đánh giá năng lực, bình luận) là append-only: chặn DELETE bằng trigger.

-- ---------- bổ sung cột cho bảng lõi ----------
ALTER TABLE metric_definitions ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE metric_definitions ADD COLUMN IF NOT EXISTS formula text;
ALTER TABLE metric_definitions ADD COLUMN IF NOT EXISTS measure_kind text;
ALTER TABLE metric_definitions ADD COLUMN IF NOT EXISTS job_families text[];
ALTER TABLE metric_definitions ADD COLUMN IF NOT EXISTS supersedes_id text;
ALTER TABLE metric_definitions ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE metric_definitions ADD COLUMN IF NOT EXISTS approved_by text;
ALTER TABLE metric_definitions ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE metric_definitions ADD COLUMN IF NOT EXISTS updated_at timestamptz;

ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS template_code text;
ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS job_family text;
ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS score_reason text;
ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS scored_at timestamptz;
ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS acknowledged_by text;
ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS activated_by text;
ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS activated_at timestamptz;
ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS finalized_by text;
ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS finalized_at timestamptz;
ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS updated_at timestamptz;

ALTER TABLE scorecard_metrics ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE scorecard_metrics ADD COLUMN IF NOT EXISTS sort_order int;
ALTER TABLE scorecard_metrics ADD COLUMN IF NOT EXISTS change_request_id text;

ALTER TABLE metric_observations ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE metric_observations ADD COLUMN IF NOT EXISTS source_ref text;
ALTER TABLE metric_observations ADD COLUMN IF NOT EXISTS revision_reason text;

CREATE INDEX IF NOT EXISTS scorecards_period_idx ON scorecards (tenant_id, legal_entity_id, period);
CREATE INDEX IF NOT EXISTS scorecard_metrics_sc_idx ON scorecard_metrics (tenant_id, scorecard_id);
CREATE INDEX IF NOT EXISTS metric_obs_metric_idx ON metric_observations (tenant_id, scorecard_metric_id);

-- ---------- OKR ----------
CREATE TABLE objectives (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  parent_id text,
  level text NOT NULL CHECK (level IN ('company','unit','individual')),
  alignment_type text NOT NULL CHECK (alignment_type IN ('root','cascade','contribute','support')),
  title text NOT NULL,
  description text,
  period text NOT NULL,
  period_from date NOT NULL,
  period_to date NOT NULL,
  owner_employment_id text NOT NULL,
  unit_id text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','closed','cancelled')),
  -- tiến độ do owner đánh giá (ratio); không cộng tự động các KR khác đơn vị
  progress numeric(6,4),
  progress_note text,
  baseline_hash text,
  created_by text NOT NULL,
  approved_by text,
  approved_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES objectives (tenant_id, id)
);
CREATE INDEX objectives_period_idx ON objectives (tenant_id, legal_entity_id, period);

CREATE TABLE key_results (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  objective_id text NOT NULL,
  code text NOT NULL,
  title text NOT NULL,
  metric_definition_id text,
  unit_label text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('increase','decrease')),
  baseline numeric(20,4),
  target numeric(20,4) NOT NULL,
  current_value numeric(20,4),
  current_as_of date,
  source text NOT NULL,
  owner_employment_id text NOT NULL,
  sort_order int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, objective_id) REFERENCES objectives (tenant_id, id)
);

-- ---------- bằng chứng, check-in, bình luận ----------
CREATE TABLE performance_evidence (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('crm_snapshot','document','work_sample','course_certificate','survey','note')),
  title text NOT NULL,
  source text NOT NULL,
  source_ref text,
  captured_at timestamptz,
  window_from date,
  window_to date,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('verified','submitted','missing','rejected')),
  injection_flag boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE INDEX perf_evidence_emp_idx ON performance_evidence (tenant_id, employment_id);

CREATE TABLE performance_checkins (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  scorecard_id text NOT NULL,
  employment_id text NOT NULL,
  scorecard_version int NOT NULL,
  week_from date NOT NULL,
  week_to date NOT NULL,
  summary text NOT NULL,
  blocker text,
  confidence text NOT NULL CHECK (confidence IN ('high','medium','low')),
  evidence_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  author_role text NOT NULL CHECK (author_role IN ('employee','manager','hr')),
  submitted_by text NOT NULL,
  submitted_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, scorecard_id) REFERENCES scorecards (tenant_id, id)
);
CREATE INDEX perf_checkins_sc_idx ON performance_checkins (tenant_id, scorecard_id);

CREATE TABLE performance_comments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  scorecard_id text,
  checkin_id text,
  observation_id text,
  kind text NOT NULL CHECK (kind IN ('comment','coaching','dispute','evidence_note','system')),
  author_user_id text NOT NULL,
  author_name text,
  author_role text NOT NULL CHECK (author_role IN ('employee','manager','hr','system')),
  body text NOT NULL,
  injection_flag boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE INDEX perf_comments_emp_idx ON performance_comments (tenant_id, employment_id);

-- Đổi mục tiêu giữa kỳ: chỉ hiệu lực tương lai, giữ dòng scorecard_metrics cũ (T092)
CREATE TABLE target_change_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  scorecard_id text NOT NULL,
  scorecard_metric_id text NOT NULL,
  metric_definition_id text NOT NULL,
  employment_id text NOT NULL,
  current_target numeric(20,4),
  proposed_target numeric(20,4) NOT NULL,
  effective_from date NOT NULL,
  reason text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','applied','rejected','cancelled')),
  approval_id text,
  new_scorecard_metric_id text,
  requested_by text NOT NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, scorecard_id) REFERENCES scorecards (tenant_id, id)
);

-- ---------- đánh giá định kỳ và 360 ----------
CREATE TABLE review_rubrics (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  scale_min int NOT NULL DEFAULT 1,
  scale_max int NOT NULL DEFAULT 5,
  criteria jsonb NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','retired')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE review_cycles (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  period_from date NOT NULL,
  period_to date NOT NULL,
  open_date date NOT NULL,
  close_date date NOT NULL,
  rubric_id text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed')),
  peer_threshold int NOT NULL DEFAULT 5,
  eligibility jsonb NOT NULL,
  privacy_notice text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code),
  FOREIGN KEY (tenant_id, rubric_id) REFERENCES review_rubrics (tenant_id, id)
);

-- Hồ sơ đánh giá của một người trong chu kỳ (máy trạng thái review)
CREATE TABLE reviews (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  cycle_id text NOT NULL,
  employment_id text NOT NULL,
  job_family text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','calibrated','finalized','appealed','resolved')),
  proposed_rating numeric(4,2),
  final_rating numeric(4,2),
  final_reviewer_id text,
  final_reason text,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, cycle_id, employment_id),
  FOREIGN KEY (tenant_id, cycle_id) REFERENCES review_cycles (tenant_id, id)
);

CREATE TABLE review_assignments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  cycle_id text NOT NULL,
  review_id text NOT NULL,
  employment_id text NOT NULL,
  reviewer_employment_id text NOT NULL,
  reviewer_role text NOT NULL CHECK (reviewer_role IN ('self','manager','peer')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','submitted','declined')),
  due_date date NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, review_id, reviewer_employment_id, reviewer_role),
  FOREIGN KEY (tenant_id, review_id) REFERENCES reviews (tenant_id, id)
);

-- Phản hồi đã gửi bị khoá (không sửa); một phản hồi cho mỗi assignment
CREATE TABLE review_responses (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  cycle_id text NOT NULL,
  review_id text NOT NULL,
  assignment_id text NOT NULL,
  employment_id text NOT NULL,
  reviewer_employment_id text NOT NULL,
  reviewer_role text NOT NULL CHECK (reviewer_role IN ('self','manager','peer')),
  ratings jsonb NOT NULL,
  overall_rating numeric(4,2),
  comment text,
  evidence_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  response_hash text NOT NULL,
  injection_flag boolean NOT NULL DEFAULT false,
  submitted_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, assignment_id),
  FOREIGN KEY (tenant_id, review_id) REFERENCES reviews (tenant_id, id)
);

-- ---------- hiệu chỉnh và khiếu nại ----------
CREATE TABLE calibration_sessions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  cycle_id text NOT NULL,
  job_family text NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  facilitator_id text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cycle_id) REFERENCES review_cycles (tenant_id, id)
);

CREATE TABLE calibration_decisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  session_id text,
  review_id text NOT NULL,
  employment_id text NOT NULL,
  from_rating numeric(4,2),
  to_rating numeric(4,2) NOT NULL,
  reason text NOT NULL,
  evidence_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  factors text[] NOT NULL DEFAULT ARRAY[]::text[],
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','applied','rejected','superseded')),
  approval_id text,
  proposed_by text NOT NULL,
  decided_by text,
  created_at timestamptz NOT NULL,
  decided_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, review_id) REFERENCES reviews (tenant_id, id)
);

CREATE TABLE performance_appeals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  review_id text NOT NULL,
  employment_id text NOT NULL,
  reason text NOT NULL,
  evidence_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','evidence_requested','resolved','withdrawn')),
  rating_at_appeal numeric(4,2),
  outcome text CHECK (outcome IS NULL OR outcome IN ('upheld','changed')),
  rating_after numeric(4,2),
  resolution text,
  resolved_by text,
  resolved_at timestamptz,
  request_note text,
  injection_flag boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, review_id) REFERENCES reviews (tenant_id, id)
);

-- ---------- năng lực và phát triển ----------
CREATE TABLE skills (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  category text NOT NULL,
  rubric jsonb NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code)
);

CREATE TABLE skill_requirements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  position_id text NOT NULL,
  skill_id text NOT NULL,
  required_level int NOT NULL CHECK (required_level BETWEEN 1 AND 5),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, position_id, skill_id),
  FOREIGN KEY (tenant_id, skill_id) REFERENCES skills (tenant_id, id)
);

-- Append-only: mỗi lần đánh giá lại là một dòng mới; mức chỉ nâng khi có bằng chứng công việc được đánh giá (T105)
CREATE TABLE skill_assessments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  skill_id text NOT NULL,
  previous_level int,
  level int CHECK (level IS NULL OR level BETWEEN 1 AND 5),
  proposed_level int,
  course_completed boolean NOT NULL DEFAULT false,
  work_evidence_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  work_evidence_assessed boolean NOT NULL DEFAULT false,
  method text NOT NULL CHECK (method IN ('manager_review','self','course_completion','calibrated')),
  reason text NOT NULL,
  assessed_by text NOT NULL,
  assessed_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, skill_id) REFERENCES skills (tenant_id, id)
);
CREATE INDEX skill_assess_emp_idx ON skill_assessments (tenant_id, employment_id, skill_id, assessed_at);

CREATE TABLE development_plans (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('development','pip')),
  title text NOT NULL,
  goal text NOT NULL,
  period_from date NOT NULL,
  period_to date NOT NULL,
  owner_employment_id text NOT NULL,
  support text,
  checkin_cadence text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','completed','cancelled')),
  approved_by text,
  approved_at timestamptz,
  employee_ack_at timestamptz,
  decision_note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE development_actions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  plan_id text NOT NULL,
  skill_id text,
  kind text NOT NULL CHECK (kind IN ('training','coaching','practice','work_evidence','pip_goal')),
  title text NOT NULL,
  success_criteria text,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started','in_progress','submitted','completed','cancelled')),
  evidence_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  completed_at timestamptz,
  sort_order int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES development_plans (tenant_id, id)
);

-- Ghi chú coaching riêng tư: chỉ người viết, nhân viên và quản lý trực tiếp trong phạm vi
CREATE TABLE coaching_notes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  plan_id text,
  author_user_id text NOT NULL,
  author_name text,
  body text NOT NULL,
  session_date date NOT NULL,
  next_session date,
  injection_flag boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- ---------- lịch sử không xoá được ----------
CREATE OR REPLACE FUNCTION g6_forbid_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Bảng % là lịch sử append-only, không được xoá', TG_TABLE_NAME;
END $$;

CREATE TRIGGER performance_appeals_no_delete BEFORE DELETE ON performance_appeals FOR EACH ROW EXECUTE FUNCTION g6_forbid_delete();
CREATE TRIGGER calibration_decisions_no_delete BEFORE DELETE ON calibration_decisions FOR EACH ROW EXECUTE FUNCTION g6_forbid_delete();
CREATE TRIGGER review_responses_no_delete BEFORE DELETE ON review_responses FOR EACH ROW EXECUTE FUNCTION g6_forbid_delete();
CREATE TRIGGER skill_assessments_no_delete BEFORE DELETE ON skill_assessments FOR EACH ROW EXECUTE FUNCTION g6_forbid_delete();
CREATE TRIGGER performance_comments_no_delete BEFORE DELETE ON performance_comments FOR EACH ROW EXECUTE FUNCTION g6_forbid_delete();

SELECT taki_enable_rls();
