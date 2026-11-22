-- TAKI ADS AI OS · migration 002 · cách ly tenant bằng row level security
-- Ứng dụng chạy bằng role taki_app (không phải owner) nên RLS luôn có hiệu lực.
-- Mỗi transaction đặt app.tenant_id bằng set_config(..., true); thiếu tenant thì không thấy dòng nào.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'taki_app') THEN
    CREATE ROLE taki_app NOLOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO taki_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO taki_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO taki_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM taki_app;

DO $$
DECLARE
  t text;
  system_tables text[] := ARRAY['tenants','users','sessions','login_attempts','jobs','outbox_events','processed_events','demo_platform_state','memberships'];
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND tb.table_type = 'BASE TABLE'
  LOOP
    IF NOT (t = ANY(system_tables)) THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))', t);
    END IF;
  END LOOP;
END $$;

-- memberships: thấy dòng của tenant hiện tại, hoặc của chính user (để chọn workspace sau đăng nhập)
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY membership_visibility ON memberships
  USING (tenant_id = current_setting('app.tenant_id', true) OR user_id = current_setting('app.user_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
