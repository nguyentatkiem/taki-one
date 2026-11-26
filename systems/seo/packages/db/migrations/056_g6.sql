-- TAKI SEO AGENT OS · migration 056 · bảng bổ sung của nhóm màn G6 (chỉ nhóm G6 sửa file này)
-- Bảng mới phải có tenant_id; khoá ngoại theo cặp (tenant_id, id). Kết thúc bằng taki_enable_rls().
-- Cột thêm vào bảng có sẵn đều nullable hoặc có DEFAULT để fixtures lõi (không liệt kê cột mới) vẫn nạp được.

-- S39: cảnh báo có xác nhận, tạm hoãn có hạn, lý do và version (optimistic concurrency)
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS acknowledged_by text;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS snoozed_until timestamptz;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS status_reason text;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;

-- S39: sự cố giao người xử lý có version
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;

-- S39: dead letter ghi lại job phát lại
ALTER TABLE dead_letters ADD COLUMN IF NOT EXISTS replay_job_id text;
ALTER TABLE dead_letters ADD COLUMN IF NOT EXISTS replay_reason text;

-- S37: tạm dừng/tiếp tục agent definition có version; nhớ trạng thái trước khi dừng (A08 cần hồi quy không tự thành active)
ALTER TABLE agent_definitions ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;
ALTER TABLE agent_definitions ADD COLUMN IF NOT EXISTS paused_from text;
ALTER TABLE agent_definitions ADD COLUMN IF NOT EXISTS paused_reason text;
ALTER TABLE agent_definitions ADD COLUMN IF NOT EXISTS updated_at timestamptz;

-- S36: bài học ghi thời điểm và ghi chú quyết định
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS decision_note text;

-- S40: người nhận báo cáo được duyệt theo hash danh sách (đổi người nhận → phải duyệt lại)
ALTER TABLE report_definitions ADD COLUMN IF NOT EXISTS recipients_approved_hash text;
ALTER TABLE report_definitions ADD COLUMN IF NOT EXISTS recipients_approved_at timestamptz;
ALTER TABLE report_definitions ADD COLUMN IF NOT EXISTS kind text;
ALTER TABLE report_definitions ADD COLUMN IF NOT EXISTS updated_at timestamptz;
ALTER TABLE report_runs ADD COLUMN IF NOT EXISTS job_id text;
ALTER TABLE report_runs ADD COLUMN IF NOT EXISTS period_start date;
ALTER TABLE report_runs ADD COLUMN IF NOT EXISTS period_end date;

-- S35: mỗi lần chạy attribution là một version run; không sửa raw order
CREATE TABLE IF NOT EXISTS attribution_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  model_version text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','completed','failed')),
  result jsonb,
  job_id text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS attribution_runs_project_idx ON attribution_runs (tenant_id, project_id, created_at DESC);

-- S36: chuỗi ngày theo nhóm thử/nhóm so sánh để vẽ xu hướng song song (không thay cho evaluateExperiment)
CREATE TABLE IF NOT EXISTS experiment_daily (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  experiment_id text NOT NULL,
  date date NOT NULL,
  arm text NOT NULL CHECK (arm IN ('treatment','comparison')),
  metric text NOT NULL,
  value numeric,
  UNIQUE (tenant_id, experiment_id, date, arm, metric),
  FOREIGN KEY (tenant_id, experiment_id) REFERENCES experiments (tenant_id, id)
);

SELECT taki_enable_rls();
