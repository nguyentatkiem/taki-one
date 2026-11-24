-- migration 056 · nhóm G6 (điều hành, quyền, kết nối, vận hành). Chỉ thêm cột nullable, không đổi bảng của nhóm khác.

-- M32: tạm dừng/tiếp tục kết nối theo runbook. Nhớ trạng thái trước khi dừng để tiếp tục đúng (không tự biến thành "đã kết nối").
ALTER TABLE integrations ADD COLUMN IF NOT EXISTS paused_from_status text;
ALTER TABLE integrations ADD COLUMN IF NOT EXISTS paused_at timestamptz;
ALTER TABLE integrations ADD COLUMN IF NOT EXISTS paused_by text;
ALTER TABLE integrations ADD COLUMN IF NOT EXISTS pause_reason text;
-- true = bị dừng bởi cờ runbook "connectors" (mở cờ thì tự tiếp tục); null/false = dừng thủ công từng kết nối.
ALTER TABLE integrations ADD COLUMN IF NOT EXISTS paused_by_flag boolean;

-- AC39: bản sao lưu có checksum để kiểm toàn vẹn object trước khi khôi phục.
ALTER TABLE backups ADD COLUMN IF NOT EXISTS checksum text;
ALTER TABLE backups ADD COLUMN IF NOT EXISTS size_bytes int;

-- Diễn tập khôi phục: lý do và số mục nhật ký thu hồi đã áp lại.
ALTER TABLE restore_drills ADD COLUMN IF NOT EXISTS reason text;
ALTER TABLE restore_drills ADD COLUMN IF NOT EXISTS journal_entries_applied int;

SELECT taki_enable_rls();
