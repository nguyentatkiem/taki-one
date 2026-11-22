-- TAKI ADS AI OS · migration 020 · nhóm B (S06, S23)
-- Lưu cấp quyền đã yêu cầu khi bắt đầu uỷ quyền, để callback không cấp vượt mức đã xin (đọc/ghi tách riêng).
-- Không thêm bảng mới nên không cần policy RLS bổ sung; cột thuộc bảng connections đã bật tenant_isolation ở 002.
ALTER TABLE connections ADD COLUMN IF NOT EXISTS requested_access text CHECK (requested_access IN ('read', 'read_write'));
