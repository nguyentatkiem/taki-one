-- TAKI WORKSPACE · migration 057 · nhóm G7 (AI, tự động hoá, quản trị thành viên, bảo mật, cá nhân)
-- Chỉ thêm cột nullable, không đổi dữ liệu hiện có.

-- Bàn giao nghỉ việc: vai trò của người nghỉ trên đối tượng (assignee/reviewer/owner/approver/sender) và ghi chú xử lý
ALTER TABLE handover_items ADD COLUMN IF NOT EXISTS role text;
ALTER TABLE handover_items ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE handover_items ADD COLUMN IF NOT EXISTS done_by text;

-- Hạn mức AI và phòng ban: phiên bản để sửa không ghi đè mù (null coi như 1)
ALTER TABLE ai_budgets ADD COLUMN IF NOT EXISTS version int;
ALTER TABLE departments ADD COLUMN IF NOT EXISTS version int;

-- Truy cập điều tra: thời hạn xin cấp, người quyết định, lý do quyết định, thu hồi
ALTER TABLE access_grants ADD COLUMN IF NOT EXISTS duration_hours int;
ALTER TABLE access_grants ADD COLUMN IF NOT EXISTS decided_by text;
ALTER TABLE access_grants ADD COLUMN IF NOT EXISTS decision_reason text;
ALTER TABLE access_grants ADD COLUMN IF NOT EXISTS revoked_by text;
ALTER TABLE access_grants ADD COLUMN IF NOT EXISTS revoked_at timestamptz;

-- Kiểm thử khôi phục: thời gian đo thực tế (ms) và bản sao lưu dùng để khôi phục
ALTER TABLE restore_tests ADD COLUMN IF NOT EXISTS duration_ms int;
ALTER TABLE restore_tests ADD COLUMN IF NOT EXISTS note text;

-- Cảnh báo bảo mật: ghi chú khi xử lý
ALTER TABLE security_alerts ADD COLUMN IF NOT EXISTS resolution_note text;

-- Tích hợp: người đưa vào danh sách đánh giá
ALTER TABLE integrations ADD COLUMN IF NOT EXISTS evaluation_requested_by text;
ALTER TABLE integrations ADD COLUMN IF NOT EXISTS evaluation_requested_at timestamptz;

SELECT taki_enable_rls();
