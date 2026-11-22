-- TAKI SEO AGENT OS · migration 054 · bảng bổ sung của nhóm màn G4 (chỉ nhóm G4 sửa file này)
-- Bảng mới phải có tenant_id; khoá ngoại theo cặp (tenant_id, id). Kết thúc bằng taki_enable_rls().

-- S22: issue kỹ thuật có optimistic concurrency, người được giao sửa và lý do đổi trạng thái
-- (resolved cần resolution_proof; accepted_risk cần lý do). Lịch sử đầy đủ nằm ở audit_events.
ALTER TABLE technical_issues ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;
ALTER TABLE technical_issues ADD COLUMN IF NOT EXISTS assignee_user_id text;
ALTER TABLE technical_issues ADD COLUMN IF NOT EXISTS status_reason text;
ALTER TABLE technical_issues ADD COLUMN IF NOT EXISTS status_changed_by text;
ALTER TABLE technical_issues ADD COLUMN IF NOT EXISTS status_changed_at timestamptz;

-- S26: ai quyết định đề xuất link và vì sao
ALTER TABLE link_proposals ADD COLUMN IF NOT EXISTS decided_by text;
ALTER TABLE link_proposals ADD COLUMN IF NOT EXISTS decision_reason text;

-- S27: bản nháp schema gắn URL inventory và changeset đã tạo (không tự áp dụng)
ALTER TABLE schema_drafts ADD COLUMN IF NOT EXISTS url_id text;
ALTER TABLE schema_drafts ADD COLUMN IF NOT EXISTS changeset_id text;

-- S28: host đích (đổi domain) và các changeset redirect/rollback đã tạo từ kế hoạch
ALTER TABLE migration_plans ADD COLUMN IF NOT EXISTS target_host text;
ALTER TABLE migration_plans ADD COLUMN IF NOT EXISTS changeset_ids jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_g4_index_obs_site_url ON index_observations (tenant_id, site_id, url, inspected_at DESC);
CREATE INDEX IF NOT EXISTS idx_g4_crawl_obs_run_url ON crawl_observations (tenant_id, crawl_run_id, url);
CREATE INDEX IF NOT EXISTS idx_g4_perf_site ON performance_runs (tenant_id, site_id, kind, device, measured_at DESC);
CREATE INDEX IF NOT EXISTS idx_g4_redirect_plan ON redirect_rules (tenant_id, plan_id);

SELECT taki_enable_rls();
