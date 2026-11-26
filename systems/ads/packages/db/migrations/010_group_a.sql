-- TAKI ADS AI OS · migration 010 · nhóm A (S02 Doanh nghiệp, S03 Bộ não, S24 Mâu thuẫn, S04 Sản phẩm)
-- Phiên bản thương hiệu và phiên bản claim (lịch sử không xoá), mô tả sản phẩm, điều kiện phân biệt claim,
-- nhật ký nạp tài liệu. Bảng mới có tenant_id: bật RLS + policy tenant_isolation như 002 và cấp quyền cho taki_app.

ALTER TABLE products ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE knowledge_claims ADD COLUMN IF NOT EXISTS condition_note text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS ingest_log jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS revoke_reason text;

CREATE TABLE IF NOT EXISTS brand_versions (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  brand_id text NOT NULL,
  version_no integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('created','edit','owner','checkpoint')),
  snapshot jsonb NOT NULL,
  snapshot_hash text NOT NULL,
  changed_fields text[] NOT NULL DEFAULT '{}',
  note text,
  actor_id text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS brand_versions_lookup ON brand_versions (tenant_id, brand_id, created_at DESC);

CREATE TABLE IF NOT EXISTS knowledge_claim_versions (
  id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  claim_id text NOT NULL,
  version_no integer NOT NULL,
  change text NOT NULL,
  snapshot jsonb NOT NULL,
  actor_id text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, claim_id) REFERENCES knowledge_claims(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS knowledge_claim_versions_lookup ON knowledge_claim_versions (tenant_id, claim_id, created_at DESC);

ALTER TABLE brand_versions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON brand_versions;
CREATE POLICY tenant_isolation ON brand_versions USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE knowledge_claim_versions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON knowledge_claim_versions;
CREATE POLICY tenant_isolation ON knowledge_claim_versions USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON brand_versions TO taki_app;
GRANT SELECT, INSERT ON knowledge_claim_versions TO taki_app;
