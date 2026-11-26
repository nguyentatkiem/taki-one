-- TAKI PEOPLE OS · migration 005 · lõi KPI/scorecard (nhóm hiệu suất bổ sung review, calibration, phát triển ở migration riêng)

CREATE TABLE metric_definitions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  unit text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('higher_better','lower_better','range','milestone')),
  numerator text,
  denominator text,
  aggregation text NOT NULL DEFAULT 'sum',
  source text NOT NULL,
  window_desc text NOT NULL,
  frequency text NOT NULL DEFAULT 'monthly',
  data_lag_days int NOT NULL DEFAULT 0,
  min_sample int,
  owner text NOT NULL,
  cap numeric(8,2),
  target_lo numeric(20,4),
  target_hi numeric(20,4),
  zero_actual_score numeric(8,2),
  zero_target_penalty_score numeric(8,2),
  missing_policy text NOT NULL DEFAULT 'null_with_coverage',
  quality_gate text,
  revision int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','retired')),
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code, revision)
);

CREATE TABLE scorecards (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  employment_id text NOT NULL,
  period text NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','reviewed','active','frozen','reviewed_final','closed')),
  effective_from date NOT NULL,
  acknowledgement_policy text NOT NULL DEFAULT 'required' CHECK (acknowledgement_policy IN ('required','optional')),
  acknowledged_at timestamptz,
  coverage numeric(6,4),
  observed_subtotal numeric(10,4),
  final_score numeric(10,4),
  score_status text,
  bonus_eligible boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, employment_id, period, version)
);

CREATE TABLE scorecard_metrics (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  scorecard_id text NOT NULL,
  metric_definition_id text NOT NULL,
  weight numeric(6,4) NOT NULL,
  target numeric(20,4),
  normalization text NOT NULL DEFAULT 'definition',
  effective_from date NOT NULL,
  effective_to date,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, scorecard_id) REFERENCES scorecards (tenant_id, id)
);

-- Quan sát: value null khi thiếu (kèm lý do); dedupe theo nguồn + cửa sổ (T093).
CREATE TABLE metric_observations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  scorecard_metric_id text NOT NULL,
  value numeric(20,4),
  numerator numeric(20,4),
  denominator numeric(20,4),
  sample_size int,
  source_snapshot_id text,
  source_key text NOT NULL,
  window_from date NOT NULL,
  window_to date NOT NULL,
  source_status text NOT NULL DEFAULT 'fresh' CHECK (source_status IN ('fresh','stale','missing','disputed')),
  missing_reason text,
  revision int NOT NULL DEFAULT 1,
  recorded_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, source_key, revision)
);
