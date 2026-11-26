-- TAKI WORKSPACE · migration 056 · nhóm G6 (hiệu suất: mục tiêu/KPI, đội nhóm, đánh giá định kỳ)
-- Cập nhật KPI: liên kết bằng chứng và người xác minh/phản hồi sai lệch (quản lý), không ghi đè bản cập nhật của nhân viên.
ALTER TABLE kpi_updates ADD COLUMN IF NOT EXISTS evidence_links jsonb;
ALTER TABLE kpi_updates ADD COLUMN IF NOT EXISTS reviewed_by text;
ALTER TABLE kpi_updates ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE kpi_updates ADD COLUMN IF NOT EXISTS review_note text;

-- Yêu cầu xem xét đánh giá đã chốt: {reason, requested_at, requested_by, resolved_at, resolution, resolved_by}
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS appeal jsonb;

-- Thẻ báo cáo trong chat (đặc tả mục 8): quản lý yêu cầu nhân viên báo cáo số liệu một KPI cho một kỳ.
CREATE TABLE IF NOT EXISTS report_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  conversation_id text NOT NULL,
  requested_by text NOT NULL,
  member_id text NOT NULL,
  kpi_id text NOT NULL REFERENCES kpis(id),
  period_id text NOT NULL REFERENCES goal_periods(id),
  due_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','submitted','cancelled')),
  submitted_update_id text,
  submitted_at timestamptz,
  message_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS report_requests_kpi_idx ON report_requests (tenant_id, kpi_id, status);

SELECT taki_enable_rls();
