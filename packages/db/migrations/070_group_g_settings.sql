-- TAKI ADS AI OS · migration 070 · nhóm G (S20 Quản trị và nhật ký, S22 Thiết lập doanh nghiệp lần đầu)
-- tenant_settings: thời hạn lưu trữ dữ liệu thô và nhật ký, hồ sơ doanh nghiệp bổ sung (loại hình, mã số thuế,
-- website, quy mô, địa chỉ, người sở hữu). Chính sách bốn mắt vẫn nằm ở tenants.four_eyes (đọc lại mỗi request).
-- Bảng có tenant_id nên bật RLS + policy tenant_isolation và cấp quyền cho taki_app như migration 002.

CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id text PRIMARY KEY REFERENCES tenants(id),
  raw_retention_days integer NOT NULL DEFAULT 365 CHECK (raw_retention_days BETWEEN 30 AND 1095),
  audit_retention_months integer NOT NULL DEFAULT 24 CHECK (audit_retention_months BETWEEN 12 AND 120),
  company_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

ALTER TABLE tenant_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_settings;
CREATE POLICY tenant_isolation ON tenant_settings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON tenant_settings TO taki_app;

-- Tra cứu nhật ký theo request ID (S20: tìm theo Request ID)
CREATE INDEX IF NOT EXISTS audit_events_request ON audit_events (tenant_id, request_id);
