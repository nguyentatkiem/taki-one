-- TAKI CRM & SALES OS · migration 057 · nhóm G7 (AI Agent, sao lưu). Chỉ thêm cột nullable.

-- Quy trình Agent (đặc tả mục 14, 20): đề xuất (agent.propose) → duyệt nghiệp vụ (agent.approve) → cấu hình kỹ thuật (agent.configure) → bật.
-- pending_change: thay đổi đang đề xuất chờ duyệt { fields, proposed_by, proposed_at, reason }.
ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS configured_by text;
ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS configured_at timestamptz;
ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS pending_change jsonb;

-- Sao lưu mã hoá (AES-256-GCM, khoá dẫn xuất từ secret của máy chủ): snapshot dữ liệu doanh nghiệp để kiểm thử khôi phục
-- vào môi trường cô lập (AC28). manifest: số dòng + checksum theo bảng, mẫu kiểm tra ACL theo thành viên, số bản ghi hợp nhất, audit.
ALTER TABLE backups ADD COLUMN IF NOT EXISTS snapshot_enc text;
ALTER TABLE backups ADD COLUMN IF NOT EXISTS snapshot_bytes int;
ALTER TABLE backups ADD COLUMN IF NOT EXISTS manifest jsonb;

SELECT taki_enable_rls();
