-- TAKI CRM & SALES OS · migration 005 · sản phẩm/bảng giá (tham chiếu danh mục chuẩn), báo giá có phiên bản, phê duyệt,
-- đơn hàng liên kết, thanh toán đọc từ nguồn tài chính, bàn giao, quyền lợi/tái mua (đặc tả mục 11, 12)

-- Tham chiếu sản phẩm từ danh mục chuẩn (CRM đọc; đề xuất giá đi qua phê duyệt). Giá trong dữ liệu mẫu là mô phỏng.
CREATE TABLE products (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  sku text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('course','coaching','service','software','membership')),
  segment text NOT NULL CHECK (segment IN ('b2c','b2b','both')),
  description text,
  benefits text[] NOT NULL DEFAULT '{}',
  unit text NOT NULL DEFAULT 'gói',
  duration_months int,
  sale_conditions text,
  active boolean NOT NULL DEFAULT true,
  catalog_source text NOT NULL DEFAULT 'catalog_demo',
  catalog_ref text,
  catalog_synced_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, sku)
);

-- Phiên bản giá có hiệu lực. Báo giá giữ snapshot (product_version) tại lúc soạn; cập nhật bảng giá không đổi ngầm báo giá đã phát hành.
-- Thuế: tax_state = not_configured → báo giá hiển thị "Chưa cấu hình thuế" và chặn phát hành bản thanh toán cuối.
CREATE TABLE product_prices (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  product_id text NOT NULL REFERENCES products(id),
  price_version int NOT NULL,
  price numeric(18,2) NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  tax_state text NOT NULL CHECK (tax_state IN ('configured','not_configured')),
  tax_rate numeric(5,2),
  tax_note text,
  effective_from date NOT NULL,
  effective_to date,
  status text NOT NULL CHECK (status IN ('active','scheduled','retired')),
  approved_by text,
  created_at timestamptz NOT NULL,
  UNIQUE (product_id, price_version)
);

-- Đề xuất cập nhật giá (M19): CRM không tự đổi danh mục chuẩn; đề xuất chờ người có thẩm quyền.
CREATE TABLE price_change_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  product_id text NOT NULL REFERENCES products(id),
  proposed_price numeric(18,2) NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  effective_from date NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL,
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  version int NOT NULL DEFAULT 1
);

-- Hạn mức giảm giá có phiên bản (minh hoạ: ≤5% sales; ≤15% trưởng nhóm; >15% giám đốc). Phải được duyệt trước dùng thật.
CREATE TABLE discount_policies (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  version int NOT NULL,
  tiers jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','active','retired')),
  is_illustrative boolean NOT NULL DEFAULT true,
  effective_from date NOT NULL,
  approved_by text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, version)
);

CREATE TABLE quotes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  opportunity_id text NOT NULL REFERENCES opportunities(id),
  customer_id text NOT NULL REFERENCES customers(id),
  currency text NOT NULL DEFAULT 'VND',
  owner_id text NOT NULL REFERENCES members(id),
  current_version_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Phiên bản báo giá: bất biến sau phát hành; sửa giá/dòng/điều khoản = phiên bản mới, huỷ hiệu lực duyệt chưa phát hành của bản cũ.
CREATE TABLE quote_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  quote_id text NOT NULL REFERENCES quotes(id),
  version_no int NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','pending_approval','approved','rejected','changes_requested','issued','accepted','expired','cancelled','superseded')),
  currency text NOT NULL DEFAULT 'VND',
  order_discount_pct numeric(5,2),
  order_discount_amount numeric(18,2),
  subtotal numeric(18,2) NOT NULL,
  discount_total numeric(18,2) NOT NULL,
  discount_pct numeric(5,2),
  net_before_tax numeric(18,2) NOT NULL,
  tax_state text NOT NULL CHECK (tax_state IN ('configured','not_configured')),
  tax_amount numeric(18,2),
  total numeric(18,2),
  valid_until date,
  payment_terms text,
  terms text,
  discount_reason text,
  approval_tier text NOT NULL DEFAULT 'none' CHECK (approval_tier IN ('none','team_lead','sales_director')),
  content_hash text NOT NULL,
  prepared_by text NOT NULL,
  submitted_at timestamptz,
  approved_at timestamptz,
  issued_at timestamptz,
  issued_by text,
  accepted_at timestamptz,
  acceptance_evidence jsonb,
  cancelled_reason text,
  supersedes_version_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (quote_id, version_no)
);

-- Dòng báo giá giữ snapshot sản phẩm (tên, phiên bản giá) tại lúc soạn.
CREATE TABLE quote_lines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  quote_version_id text NOT NULL REFERENCES quote_versions(id),
  line_no int NOT NULL,
  product_id text NOT NULL REFERENCES products(id),
  product_version int NOT NULL,
  product_name text NOT NULL,
  unit text,
  quantity numeric(12,2) NOT NULL,
  unit_price numeric(18,2) NOT NULL,
  line_discount_pct numeric(5,2),
  line_discount_amount numeric(18,2),
  line_subtotal numeric(18,2) NOT NULL,
  line_discount numeric(18,2) NOT NULL,
  order_discount_alloc numeric(18,2) NOT NULL DEFAULT 0,
  line_net numeric(18,2) NOT NULL,
  tax_state text NOT NULL CHECK (tax_state IN ('configured','not_configured')),
  tax_rate numeric(5,2),
  line_tax numeric(18,2),
  UNIQUE (quote_version_id, line_no)
);

-- Liên kết xem báo giá cho khách: token ngẫu nhiên (chỉ lưu hash), có hạn, thu hồi được; không dùng URL đoán được.
CREATE TABLE quote_share_links (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  quote_version_id text NOT NULL REFERENCES quote_versions(id),
  token_hash text NOT NULL UNIQUE,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  view_count int NOT NULL DEFAULT 0
);

-- Yêu cầu phê duyệt gắn object + entity_version + content_hash. Người đề nghị không là người duyệt. Optimistic locking qua version.
CREATE TABLE approval_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  object_type text NOT NULL CHECK (object_type IN ('quote_version','price_change','sequence','pipeline_config','won_evidence','agent')),
  object_id text NOT NULL,
  quote_id text,
  opportunity_id text,
  entity_version int NOT NULL,
  content_hash text,
  tier text NOT NULL,
  title text NOT NULL,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL,
  approver_member_ids text[] NOT NULL DEFAULT '{}',
  approver_role text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','changes_requested','invalidated')),
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  invalidated_reason text,
  due_at timestamptz,
  version int NOT NULL DEFAULT 1
);
CREATE INDEX approval_requests_status_idx ON approval_requests (tenant_id, status, requested_at DESC);

-- Quyết định (append-only) gắn đúng phiên bản + hash nội dung.
CREATE TABLE approval_decisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  request_id text NOT NULL REFERENCES approval_requests(id),
  decision text NOT NULL CHECK (decision IN ('approved','rejected','changes_requested')),
  reason text,
  entity_version int NOT NULL,
  content_hash text,
  decided_by text NOT NULL,
  decided_at timestamptz NOT NULL,
  outcome text NOT NULL DEFAULT 'accepted' CHECK (outcome IN ('accepted','rejected_stale','rejected_duplicate'))
);

-- Liên kết đơn hàng ngoài CRM: business_key ổn định (opportunity + lần đóng) → phát lại không sinh đơn mới (AC16).
-- external_order_id duy nhất trong namespace nguồn (không coi số đơn giống nhau ở hai hệ thống là một).
CREATE TABLE order_links (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  opportunity_id text NOT NULL REFERENCES opportunities(id),
  closure_id text REFERENCES opportunity_closures(id),
  customer_id text NOT NULL REFERENCES customers(id),
  business_key text NOT NULL,
  source_system text NOT NULL DEFAULT 'order_system',
  external_order_id text,
  status text NOT NULL CHECK (status IN ('requested','linked','failed','needs_reconcile','cancelled')),
  order_total numeric(18,2),
  currency text NOT NULL DEFAULT 'VND',
  due_date date,
  attempts int NOT NULL DEFAULT 0,
  last_error text,
  requested_at timestamptz NOT NULL,
  linked_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, business_key)
);
CREATE UNIQUE INDEX order_links_external_uq ON order_links (tenant_id, source_system, external_order_id) WHERE external_order_id IS NOT NULL;

-- Sổ sự kiện thanh toán (append-only) từ hệ thống tài chính: event_id duy nhất trong nguồn; event trùng không cộng tiền.
CREATE TABLE payment_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_link_id text NOT NULL REFERENCES order_links(id),
  source_system text NOT NULL DEFAULT 'finance',
  event_id text NOT NULL,
  aggregate_version int NOT NULL,
  kind text NOT NULL CHECK (kind IN ('received','refunded','snapshot','order_total','cancelled')),
  amount numeric(18,2),
  gross_received numeric(18,2),
  refunded numeric(18,2),
  order_total numeric(18,2),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  correlation_id text,
  UNIQUE (tenant_id, source_system, event_id)
);

-- Bản đọc thanh toán tính lại từ sổ (không nhận PATCH từ người dùng).
CREATE TABLE payment_snapshots (
  order_link_id text PRIMARY KEY REFERENCES order_links(id),
  tenant_id text NOT NULL REFERENCES tenants(id),
  source_system text NOT NULL DEFAULT 'finance',
  aggregate_version int NOT NULL,
  order_total numeric(18,2),
  gross_received numeric(18,2) NOT NULL DEFAULT 0,
  refunded numeric(18,2) NOT NULL DEFAULT 0,
  net_received numeric(18,2) NOT NULL DEFAULT 0,
  outstanding numeric(18,2),
  cancelled boolean NOT NULL DEFAULT false,
  gaps int[] NOT NULL DEFAULT '{}',
  as_of timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

-- Bàn giao sau chốt: trạng thái độc lập (Chưa gửi → Đã gửi → Đã nhận/Cần bổ sung → Hoàn tất). Một lần chốt (closure) → một yêu cầu.
-- Ghi danh/quyền học chỉ cấp khi hệ thống có thẩm quyền xác nhận điều kiện thanh toán (enrollment_state).
CREATE TABLE handoffs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  opportunity_id text NOT NULL REFERENCES opportunities(id),
  closure_id text NOT NULL REFERENCES opportunity_closures(id),
  customer_id text NOT NULL REFERENCES customers(id),
  order_link_id text REFERENCES order_links(id),
  status text NOT NULL DEFAULT 'not_sent' CHECK (status IN ('not_sent','sent','received','needs_info','completed')),
  target_system text NOT NULL CHECK (target_system IN ('cskh','lms','ops')),
  target_ref text,
  receiver_member_id text REFERENCES members(id),
  -- { buyer_verified, product, product_version, commitments[], payment_terms, scope, schedule, checklist[{item, done}] }
  package jsonb NOT NULL DEFAULT '{}'::jsonb,
  enrollment_state text NOT NULL DEFAULT 'not_applicable' CHECK (enrollment_state IN ('not_applicable','waiting_payment','requested','granted','blocked')),
  needs_info_note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  sent_at timestamptz,
  received_at timestamptz,
  completed_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, closure_id)
);

-- Quyền lợi đang có (khoá học, gói coaching) để theo dõi hết hạn và tái mua.
CREATE TABLE customer_entitlements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_id text NOT NULL REFERENCES customers(id),
  product_id text NOT NULL REFERENCES products(id),
  opportunity_id text REFERENCES opportunities(id),
  starts_on date NOT NULL,
  ends_on date,
  benefits text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('active','expired','cancelled')),
  source_system text NOT NULL DEFAULT 'lms',
  created_at timestamptz NOT NULL
);

-- Yêu cầu hỗ trợ (đọc từ hệ thống CSKH): sự cố chưa xử lý có thể chặn chiến dịch bán thêm theo chính sách.
CREATE TABLE support_cases (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_id text NOT NULL REFERENCES customers(id),
  code text NOT NULL,
  subject text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('low','medium','high')),
  status text NOT NULL CHECK (status IN ('open','pending','resolved')),
  blocks_upsell boolean NOT NULL DEFAULT false,
  opened_at timestamptz NOT NULL,
  resolved_at timestamptz,
  source_system text NOT NULL DEFAULT 'cskh'
);
