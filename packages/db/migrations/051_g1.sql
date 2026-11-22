-- TAKI SEO AGENT OS · migration 051 · bảng bổ sung của nhóm màn G1 (chỉ nhóm G1 sửa file này)
-- Bảng mới phải có tenant_id; khoá ngoại theo cặp (tenant_id, id). Kết thúc bằng taki_enable_rls().
-- S02/S03 dự án, S04 kết nối, S05/S06 tri thức và claim, S07 mục tiêu.

-- S02: lý do lưu trữ dự án (lưu trữ không xoá lịch sử, chỉ đặt status archived).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS archived_reason text;

-- S04: thu hồi kết nối giữ lịch sử (không xoá dòng), ghi thời điểm và lý do.
ALTER TABLE connections ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
ALTER TABLE connections ADD COLUMN IF NOT EXISTS revoked_reason text;

-- S04: OAuth state lưu dạng hash (cột state), PKCE verifier chỉ ở server (không bao giờ trả client),
-- project và kết quả callback để đối soát.
ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS code_verifier text;
ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS project_id text;
ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS outcome text;

-- S05: chủ đề, người duyệt, chuỗi phiên bản (bản mới thay bản cũ) và kích thước nội dung đã làm sạch.
ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS topic text;
ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS reviewed_by text;
ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS supersedes_id text;
ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS superseded_by_id text;
ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS char_count int;

-- S05: mâu thuẫn nguồn tạo nhiệm vụ xác minh (work item) cho owner, không tự chọn bên.
ALTER TABLE knowledge_conflicts ADD COLUMN IF NOT EXISTS work_item_id text;
ALTER TABLE knowledge_conflicts ADD COLUMN IF NOT EXISTS winning_document_id text;
ALTER TABLE knowledge_conflicts ADD COLUMN IF NOT EXISTS resolved_by text;

-- S06: lịch sử quyết định trên claim (bất biến): xác minh, tranh chấp, yêu cầu chuyên gia, thu hồi, mở lại.
CREATE TABLE claim_reviews (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  claim_id text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('verify','dispute','request_expert','revoke','evidence_added','reopen','created')),
  note text,
  reviewer_id text NOT NULL,
  reviewer_type text NOT NULL DEFAULT 'user' CHECK (reviewer_type IN ('user','agent','system')),
  claim_version int NOT NULL,
  from_status text,
  to_status text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, claim_id) REFERENCES claims (tenant_id, id)
);
CREATE INDEX claim_reviews_claim_idx ON claim_reviews (tenant_id, claim_id, created_at);

-- Lịch sử duyệt claim bất biến: chặn UPDATE/DELETE bằng trigger (GRANT của taki_enable_rls ở migration sau
-- không mở lại được quyền sửa).
CREATE OR REPLACE FUNCTION taki_g1_immutable_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Bảng % là lịch sử bất biến, không sửa hoặc xoá', TG_TABLE_NAME;
END $$;
CREATE TRIGGER claim_reviews_immutable BEFORE UPDATE OR DELETE ON claim_reviews FOR EACH ROW EXECUTE FUNCTION taki_g1_immutable_row();

SELECT taki_enable_rls();
