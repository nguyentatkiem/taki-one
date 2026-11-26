-- TAKI WORKSPACE · migration 052 · nhóm G2 (tài liệu, tìm kiếm, thông báo, danh bạ)
-- Quyền quản lý tài liệu được cấp riêng cho thành viên (ngoài chủ sở hữu): đổi quyền, chia sẻ vào hội thoại có cấp quyền đọc.
ALTER TABLE document_permissions ADD COLUMN IF NOT EXISTS can_manage boolean;
-- Lý do cấp/thu hồi quyền (ghi kèm nhật ký)
ALTER TABLE document_permissions ADD COLUMN IF NOT EXISTS revoked_by text;

SELECT taki_enable_rls();
