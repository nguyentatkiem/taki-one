-- migration 052 · nhóm G2 (chương trình, chính sách, cấp bậc, chiến dịch, tài nguyên, link, coupon).
-- Chỉ thêm cột nullable và bảng mới có tenant_id (RLS bật ở cuối).

-- Điều kiện tham gia chương trình dạng cấu hình có schema (không phải đoạn văn tự do):
-- { "requirements": ["..."], "documents": ["..."], "note": "..." }. NULL = chưa cấu hình (chặn mở đăng ký).
ALTER TABLE programs ADD COLUMN IF NOT EXISTS eligibility jsonb;

-- Cấu hình cấp bậc: ai sửa, khi nào; điều kiện thưởng mốc riêng (không có loại thưởng tuyển người).
ALTER TABLE tier_rules ADD COLUMN IF NOT EXISTS bonus_condition text;
ALTER TABLE tier_rules ADD COLUMN IF NOT EXISTS updated_by text;
ALTER TABLE tier_rules ADD COLUMN IF NOT EXISTS updated_at timestamptz;

-- Link sâu trong landing được phép (NULL = dùng URL của landing). Luôn đã qua kiểm tra allowlist + chặn tham số chuyển hướng (AC11).
ALTER TABLE referral_links ADD COLUMN IF NOT EXISTS destination_url text;

-- Người chốt cấp và quy tắc đã dùng khi chốt (để giải thích, không tính lại hồi tố).
ALTER TABLE partner_tiers ADD COLUMN IF NOT EXISTS locked_by text;
ALTER TABLE partner_tiers ADD COLUMN IF NOT EXISTS rules_hash text;

-- Điều chỉnh cơ sở xếp hạng khi nguồn tới muộn (hoàn, thu) sau khi cấp đã chốt (AC10):
-- KHÔNG đổi cấp đã chốt, KHÔNG đổi rate đã ghim trên đơn; chênh lệch ghi sang kỳ mở (carry_to_period) để kỳ đánh giá kế tiếp tính.
CREATE TABLE IF NOT EXISTS tier_adjustments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  partner_tier_id text NOT NULL REFERENCES partner_tiers(id),
  partner_id text NOT NULL REFERENCES partners(id),
  program_id text NOT NULL REFERENCES programs(id),
  basis_period text NOT NULL,
  applies_to_period text NOT NULL,
  locked_tier text NOT NULL,
  locked_basis_minor bigint NOT NULL,
  recomputed_basis_minor bigint NOT NULL,
  recomputed_tier text,
  delta_minor bigint NOT NULL CHECK (delta_minor <> 0),
  carry_to_period text NOT NULL,
  note text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, partner_tier_id, recomputed_basis_minor)
);
CREATE INDEX IF NOT EXISTS tier_adjustments_carry_idx ON tier_adjustments (tenant_id, program_id, carry_to_period);

SELECT taki_enable_rls();
