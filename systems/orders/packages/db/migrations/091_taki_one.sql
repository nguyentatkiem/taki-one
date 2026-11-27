-- migration 091 · cầu nối TAKI ONE v1.7: mã giới thiệu đối tác (tuỳ chọn) để phát trong sự kiện order.confirmed.
-- Chỉ thêm cột nullable; không đổi dữ liệu cũ.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS partner_ref text CHECK (partner_ref IS NULL OR length(partner_ref) BETWEEN 2 AND 60);
