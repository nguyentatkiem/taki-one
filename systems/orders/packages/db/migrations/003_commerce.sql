-- migration 003 · khách hàng (tham chiếu CRM), sản phẩm, nguồn CRM, đơn hàng, dòng, phiên bản, điều chỉnh
-- CRM là nguồn chuẩn khách hàng/cơ hội/báo giá; app giữ snapshot có version (đặc tả mục 1, 4).
-- dataset: 'DEMO-A' (bộ số liệu dashboard), 'SCENARIO' (fixture tình huống riêng RF-205, GATE-001), 'LIVE' (dữ liệu thật).

CREATE TABLE customers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  crm_customer_id text NOT NULL,
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('b2b','b2c')),
  legal_name text NOT NULL,
  display_name text NOT NULL,
  tax_code text,
  address text,
  billing_email text,
  contract_email text,
  crm_version int NOT NULL DEFAULT 1,
  synced_at timestamptz,
  search_text text NOT NULL DEFAULT '',
  is_demo boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, crm_customer_id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE customer_contacts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_id text NOT NULL REFERENCES customers(id),
  full_name text NOT NULL,
  title text,
  email text,
  phone_masked text,
  roles text[] NOT NULL DEFAULT '{}',
  authority_verified boolean NOT NULL DEFAULT false,
  authority_ref text,
  authority_verified_by text,
  can_contact_billing boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  sku text NOT NULL,
  name text NOT NULL,
  version int NOT NULL DEFAULT 1,
  kind text NOT NULL CHECK (kind IN ('course','coaching','implementation','community','workshop','service')),
  unit text NOT NULL,
  default_tax_state text NOT NULL DEFAULT 'unknown' CHECK (default_tax_state IN ('configured','exempt','unknown')),
  default_tax_rate numeric(6,4),
  entitlement_template jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_demo boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, sku, version)
);

-- Nguồn CRM mô phỏng (cơ hội thắng + báo giá). Bản thật đọc qua adapter CRM; app KHÔNG sửa bảng này.
CREATE TABLE crm_opportunities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  source_system text NOT NULL DEFAULT 'crm',
  opportunity_id text NOT NULL,
  customer_id text NOT NULL REFERENCES customers(id),
  owner_member_id text,
  title text NOT NULL,
  stage text NOT NULL,
  won_at timestamptz,
  won_occurrence_id text,
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  quote_code text NOT NULL,
  quote_version int NOT NULL,
  quote_status text NOT NULL CHECK (quote_status IN ('draft','pending_approval','accepted','expired','rejected')),
  quote_valid_until date,
  quote_snapshot jsonb NOT NULL,
  quote_hash text NOT NULL,
  crm_version int NOT NULL DEFAULT 1,
  received_at timestamptz NOT NULL,
  UNIQUE (tenant_id, source_system, opportunity_id, won_occurrence_id)
);

CREATE TABLE orders (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  customer_id text NOT NULL REFERENCES customers(id),
  buyer_snapshot jsonb NOT NULL,
  payer_snapshot jsonb,
  source_system text NOT NULL,
  source_key text NOT NULL,
  opportunity_ref text,
  quote_ref text,
  quote_version int,
  quote_hash text,
  currency text NOT NULL DEFAULT 'VND',
  channel text NOT NULL DEFAULT 'b2b' CHECK (channel IN ('b2b','b2c')),
  owner_member_id text REFERENCES members(id),
  team_id text REFERENCES teams(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','confirmed','closed','cancelled')),
  version int NOT NULL DEFAULT 1,
  contract_required boolean NOT NULL DEFAULT true,
  fulfillment_gate jsonb NOT NULL DEFAULT '{"require_contract_signed": true, "min_paid_amount": null}'::jsonb,
  subtotal numeric(18,2),
  discount_total numeric(18,2) NOT NULL DEFAULT 0,
  order_discount numeric(18,2) NOT NULL DEFAULT 0,
  tax_total numeric(18,2),
  fees_total numeric(18,2) NOT NULL DEFAULT 0,
  total numeric(18,2),
  tax_complete boolean NOT NULL DEFAULT false,
  -- Tổng đơn tại thời điểm xác nhận (bất biến). Nghĩa vụ hiện tại = original_total + điều chỉnh đã duyệt (read model cache).
  original_total numeric(18,2),
  current_obligation numeric(18,2),
  confirmed_at timestamptz,
  confirmed_by text,
  confirmed_version int,
  confirmed_hash text,
  closed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  notes text,
  dataset text NOT NULL DEFAULT 'LIVE' CHECK (dataset IN ('DEMO-A','SCENARIO','LIVE')),
  is_demo boolean NOT NULL DEFAULT false,
  search_text text NOT NULL DEFAULT '',
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, source_key),
  UNIQUE (tenant_id, code),
  CHECK (status NOT IN ('confirmed','closed') OR (original_total IS NOT NULL AND tax_complete AND confirmed_hash IS NOT NULL))
);
CREATE INDEX orders_list_idx ON orders (tenant_id, legal_entity_id, status, created_at DESC);
CREATE INDEX orders_owner_idx ON orders (tenant_id, owner_member_id);

CREATE TABLE order_lines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_id text NOT NULL REFERENCES orders(id),
  seq int NOT NULL,
  product_id text REFERENCES products(id),
  product_version int,
  sku text NOT NULL,
  name text NOT NULL,
  description text,
  quantity numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL,
  unit_price numeric(18,2) NOT NULL CHECK (unit_price >= 0),
  line_discount numeric(18,2) NOT NULL DEFAULT 0 CHECK (line_discount >= 0),
  order_discount_share numeric(18,2) NOT NULL DEFAULT 0,
  net numeric(18,2) NOT NULL,
  tax_state text NOT NULL CHECK (tax_state IN ('configured','exempt','unknown')),
  tax_rate numeric(6,4),
  tax_amount numeric(18,2),
  total numeric(18,2),
  -- Quyền lợi đi kèm: phạm vi, số người, lịch, thời hạn, điều kiện chuyển/hoãn (gói học, coaching).
  entitlement jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (order_id, seq),
  CHECK (tax_state <> 'unknown' OR (tax_amount IS NULL AND total IS NULL))
);

-- Snapshot bất biến (xác nhận, điều chỉnh) + hash. Không UPDATE/DELETE.
CREATE TABLE order_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_id text NOT NULL REFERENCES orders(id),
  version int NOT NULL,
  kind text NOT NULL CHECK (kind IN ('confirmed','adjusted','cancelled','closed')),
  snapshot jsonb NOT NULL,
  content_hash text NOT NULL,
  reason text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (order_id, version, kind)
);

-- Điều chỉnh: không sửa trực tiếp tổng đơn đã chốt; delta có loại, lý do, người duyệt (đặc tả mục 4, 14).
CREATE TABLE order_adjustments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_id text NOT NULL REFERENCES orders(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('decrease','increase','cancel_partial','cancel_remaining')),
  base_version int NOT NULL,
  delta numeric(18,2) NOT NULL CHECK (delta <> 0),
  reason text NOT NULL,
  amendment_contract_id text,
  schedule_proposal jsonb,
  impact jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('draft','pending_approval','approved','rejected','withdrawn')),
  approval_id text,
  requested_by text NOT NULL,
  effective_date date,
  created_at timestamptz NOT NULL,
  decided_at timestamptz,
  UNIQUE (tenant_id, code),
  CHECK ((kind = 'increase') = (delta > 0))
);

-- Nhật ký nhận sự kiện tạo đơn từ CRM (AC01): gửi lại cùng sự kiện trả cùng order_id, vẫn ghi log nhận lặp.
CREATE TABLE order_source_receipts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  source_key text NOT NULL,
  order_id text NOT NULL REFERENCES orders(id),
  payload_hash text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('created','replayed','conflict')),
  received_by text,
  received_at timestamptz NOT NULL
);
CREATE INDEX order_source_receipts_key ON order_source_receipts (tenant_id, source_key);
