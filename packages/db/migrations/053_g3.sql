-- migration 053 · nhóm G3 (lead, trùng, attribution, đơn). Chỉ thêm cột nullable; không đổi ràng buộc của 003.
-- referrals.contact_hash: hash liên hệ (số điện thoại chuẩn hoá hoặc email chữ thường) do MÁY CHỦ tính để tra trùng;
-- KHÔNG lưu liên hệ gốc, KHÔNG trả về cổng đối tác (đặc tả mục 6, AC14).
ALTER TABLE referrals ADD COLUMN contact_hash text;
-- Nội dung bổ sung do người gửi nhập: dữ liệu không đáng tin (render văn bản thuần, gắn cờ injection).
ALTER TABLE referrals ADD COLUMN note text;
ALTER TABLE referrals ADD COLUMN injection_flags text[];
-- Kênh tạo (portal | staff | crm) và người tạo: dùng để kiểm tra người xét độc lập (không giao người đang tranh chấp).
ALTER TABLE referrals ADD COLUMN created_via text;
ALTER TABLE referrals ADD COLUMN created_by text;
-- Lý do quyết định tiếp nhận / từ chối lead (chỉ nhân viên có quyền xem).
ALTER TABLE referrals ADD COLUMN decision_reason text;
CREATE INDEX referrals_contact_hash_idx ON referrals (tenant_id, contact_hash);

-- Hồ sơ trùng/tranh chấp lead: ai phân công người xét, khi nào; quyết định gắn referral thắng và revision attribution đã ghi.
ALTER TABLE lead_cases ADD COLUMN assigned_by text;
ALTER TABLE lead_cases ADD COLUMN assigned_at timestamptz;
ALTER TABLE lead_cases ADD COLUMN winner_referral_id text;
ALTER TABLE lead_cases ADD COLUMN attribution_revision int;

SELECT taki_enable_rls();
