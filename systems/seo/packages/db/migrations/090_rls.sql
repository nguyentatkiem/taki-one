-- TAKI SEO AGENT OS · migration 090 · cách ly tenant bằng row level security (ENABLE + FORCE).
-- Ứng dụng chạy bằng role taki_app (không phải owner, không BYPASSRLS) nên RLS luôn có hiệu lực (T008).
-- Mỗi transaction đặt app.tenant_id bằng set_config(..., true); thiếu tenant thì không thấy dòng nào.
-- Migration module mới (050-089) cũng phải kết thúc bằng SELECT taki_enable_rls();

SELECT taki_enable_rls();

-- Bảng bất biến: revision, audit
REVOKE UPDATE, DELETE, TRUNCATE ON content_revisions, brief_revisions, policy_revisions, goal_revisions, audit_events FROM taki_app;

-- memberships: thấy dòng của tenant hiện tại hoặc của chính user (để chọn workspace sau đăng nhập)
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY membership_visibility ON memberships
  USING (tenant_id = current_setting('app.tenant_id', true) OR user_id = current_setting('app.user_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
