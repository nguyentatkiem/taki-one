-- TAKI CRM & SALES OS · migration 090 · cách ly doanh nghiệp bằng row level security (ENABLE + FORCE).
-- Ứng dụng chạy bằng role taki_app (không phải owner, không BYPASSRLS) nên RLS luôn có hiệu lực.
-- Mỗi transaction đặt app.tenant_id bằng set_config(..., true); thiếu tenant thì không thấy dòng nào.
-- Migration bổ sung của nhóm (05N_gN.sql) cũng kết thúc bằng SELECT taki_enable_rls();

SELECT taki_enable_rls();

-- memberships: thấy dòng của tenant hiện tại hoặc của chính user (để chọn doanh nghiệp sau đăng nhập)
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY membership_visibility ON memberships
  USING (tenant_id = current_setting('app.tenant_id', true) OR user_id = current_setting('app.user_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
