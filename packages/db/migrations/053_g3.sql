-- TAKI SEO AGENT OS · migration 053 · bảng bổ sung của nhóm màn G3 (chỉ nhóm G3 sửa file này)
-- Bảng mới phải có tenant_id; khoá ngoại theo cặp (tenant_id, id). Kết thúc bằng taki_enable_rls().

-- S16: quyết định duyệt gắn block (yêu cầu sửa tại đoạn cụ thể) và hạn hiệu lực của approval nội dung.
ALTER TABLE content_approvals ADD COLUMN IF NOT EXISTS block_id text;
ALTER TABLE content_approvals ADD COLUMN IF NOT EXISTS expires_at timestamptz;
CREATE INDEX IF NOT EXISTS content_approvals_content_idx ON content_approvals (tenant_id, content_id, revision_id);
CREATE INDEX IF NOT EXISTS review_checks_content_idx ON review_checks (tenant_id, content_id, revision_id, checked_at DESC);

-- S17: người tạo ảnh (creator/nguồn) và cờ ảnh trang trí (alt rỗng hợp lệ, T051).
ALTER TABLE assets ADD COLUMN IF NOT EXISTS creator text;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS decorative boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS asset_usages_content_idx ON asset_usages (tenant_id, content_id);

-- S21: quyết định làm mới theo URL (đánh dấu, tạo brief, tạo việc, hoãn) kèm bằng chứng tại thời điểm quyết định.
CREATE TABLE IF NOT EXISTS refresh_decisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  site_id text NOT NULL,
  url text NOT NULL,
  content_id text,
  action text NOT NULL CHECK (action IN ('mark_candidate','create_brief','create_work_item','defer')),
  reason text NOT NULL,
  defer_until date,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_ref text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS refresh_decisions_idx ON refresh_decisions (tenant_id, site_id, url, created_at DESC);

SELECT taki_enable_rls();
