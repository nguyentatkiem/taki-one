-- migration 006 · phê duyệt, hoá đơn, bàn giao, cổng khách, kết nối, webhook inbox, AI agent, xuất dữ liệu

-- Phê duyệt gắn đúng phiên bản + hash nội dung; quyết định nguyên tử (compare-and-swap trên state + version).
CREATE TABLE approval_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  object_code text,
  order_id text,
  object_version int NOT NULL,
  content_hash text NOT NULL,
  title text NOT NULL,
  summary text,
  amount numeric(18,2),
  currency text,
  requested_by text NOT NULL,
  policy_id text,
  approver_roles text[] NOT NULL,
  require_step_up boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected','changes_requested','expired','withdrawn')),
  due_at timestamptz,
  decided_at timestamptz,
  decided_by text,
  dataset text NOT NULL DEFAULT 'LIVE',
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE INDEX approval_requests_pending ON approval_requests (tenant_id, state, due_at);
CREATE UNIQUE INDEX approval_one_pending ON approval_requests (object_type, object_id, object_version) WHERE state = 'pending';

CREATE TABLE approval_decisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  approval_id text NOT NULL REFERENCES approval_requests(id),
  decision text NOT NULL CHECK (decision IN ('approved','rejected','changes_requested','expired','withdrawn')),
  reason text,
  decided_by text NOT NULL,
  on_behalf_of text,
  delegation_id text,
  object_version int NOT NULL,
  content_hash text NOT NULL,
  step_up_at timestamptz,
  created_at timestamptz NOT NULL
);

CREATE TABLE invoice_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  order_id text NOT NULL REFERENCES orders(id),
  kind text NOT NULL CHECK (kind IN ('original','adjustment','replacement')),
  related_invoice_id text,
  buyer_snapshot jsonb NOT NULL,
  lines_snapshot jsonb NOT NULL,
  tax_snapshot jsonb NOT NULL,
  order_version int NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','needs_info','pending_accounting','submitted','unknown','issued','failed','cancelled')),
  missing_fields text[] NOT NULL DEFAULT '{}',
  provider text,
  provider_request_key text NOT NULL UNIQUE,
  requested_by text NOT NULL,
  submitted_by text,
  submitted_at timestamptz,
  last_checked_at timestamptz,
  failure_reason text,
  note text,
  dataset text NOT NULL DEFAULT 'LIVE',
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Kết quả từ nhà cung cấp hoá đơn có thẩm quyền (chỉ trạng thái nguồn mới hiển thị chính thức). Không tự dựng PDF thay hoá đơn.
CREATE TABLE invoice_documents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  invoice_request_id text NOT NULL REFERENCES invoice_requests(id),
  provider text NOT NULL,
  external_id text NOT NULL,
  invoice_no text,
  series text,
  status text NOT NULL CHECK (status IN ('issued','adjusted','replaced','cancelled')),
  issued_at timestamptz,
  xml_document_id text,
  pdf_document_id text,
  is_simulated boolean NOT NULL DEFAULT true,
  received_at timestamptz NOT NULL,
  UNIQUE (provider, external_id)
);

-- Một yêu cầu bàn giao cho cùng order version (AC27/AC33); gửi thành công ≠ cấp quyền thành công.
CREATE TABLE fulfillment_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  order_id text NOT NULL REFERENCES orders(id),
  order_version int NOT NULL,
  target text NOT NULL CHECK (target IN ('lms','operations')),
  entitlement_lines jsonb NOT NULL,
  recipient jsonb NOT NULL,
  gates jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('ready','sent','unknown','accepted','in_progress','completed','failed','cancelled')),
  request_key text NOT NULL UNIQUE,
  external_id text,
  accepted_at timestamptz,
  completed_at timestamptz,
  last_checked_at timestamptz,
  error text,
  requested_by text NOT NULL,
  executed_by text,
  dataset text NOT NULL DEFAULT 'LIVE',
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  UNIQUE (order_id, order_version, target)
);

CREATE TABLE fulfillment_checklist (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_id text NOT NULL REFERENCES orders(id),
  key text NOT NULL,
  label text NOT NULL,
  done boolean NOT NULL DEFAULT false,
  done_by text,
  done_at timestamptz,
  evidence_ref text,
  UNIQUE (order_id, key)
);

-- Cổng khách: định danh riêng (không phải nhân viên), grant theo quan hệ cụ thể với từng đơn (người mua/người trả/người học).
CREATE TABLE portal_users (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_id text NOT NULL REFERENCES customers(id),
  contact_id text REFERENCES customer_contacts(id),
  email text NOT NULL,
  display_name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, email)
);

CREATE TABLE portal_grants (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  portal_user_id text NOT NULL REFERENCES portal_users(id),
  order_id text NOT NULL REFERENCES orders(id),
  relation text NOT NULL CHECK (relation IN ('buyer','payer','learner')),
  scopes text[] NOT NULL,
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL,
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by text,
  UNIQUE (portal_user_id, order_id, relation)
);

CREATE TABLE portal_links (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  portal_user_id text NOT NULL REFERENCES portal_users(id),
  token_hash text NOT NULL UNIQUE,
  purpose text NOT NULL DEFAULT 'login',
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL
);

-- Bảng hệ thống (tra cứu theo cookie trước khi biết tenant); handler luôn đọc grant trong tenantTx.
CREATE TABLE portal_sessions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  portal_user_id text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  step_up_at timestamptz,
  revoked_at timestamptz
);

CREATE TABLE support_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  portal_user_id text NOT NULL REFERENCES portal_users(id),
  order_id text REFERENCES orders(id),
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','closed')),
  assignee_member_id text,
  created_at timestamptz NOT NULL
);

-- Kết nối: secret chỉ lưu TÊN tham chiếu trong kho bí mật, không lưu giá trị. Chưa cấu hình → not_connected (không giả "đã kết nối").
CREATE TABLE integrations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('crm','workspace','people','bank','gateway','esign','invoice','accounting','lms','operations')),
  name text NOT NULL,
  status text NOT NULL CHECK (status IN ('not_connected','sandbox','connected','degraded','error')),
  mapping_status text NOT NULL DEFAULT 'designed',
  provider_name text,
  secret_ref text,
  sandbox_enabled boolean NOT NULL DEFAULT true,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  simulate jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_sync_at timestamptz,
  last_error text,
  owner_member_id text,
  note text,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, kind)
);

-- Inbox webhook: lưu trước ACK, xử lý bất đồng bộ; event trùng trả trạng thái xử lý cũ (đặc tả mục 15). Bảng hệ thống.
CREATE TABLE webhook_inbox (
  id text PRIMARY KEY,
  tenant_id text,
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  merchant_account text,
  signature_ok boolean NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('received','processed','rejected','failed','dead')),
  outcome text,
  error text,
  attempts int NOT NULL DEFAULT 0,
  received_at timestamptz NOT NULL,
  processed_at timestamptz,
  UNIQUE (provider, event_id)
);

-- Lời gọi ra ngoài (ký, hoàn, hoá đơn, LMS): request_key, kết quả, Unknown khi timeout → reconcile trước retry.
CREATE TABLE connector_calls (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  connector text NOT NULL,
  operation text NOT NULL,
  request_key text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('ok','timeout','error','lookup_found','lookup_not_found')),
  external_id text,
  error text,
  actor_id text,
  created_at timestamptz NOT NULL
);
CREATE INDEX connector_calls_key ON connector_calls (tenant_id, connector, request_key);

CREATE TABLE ai_agents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  key text NOT NULL,
  name text NOT NULL,
  owner_member_id text,
  prompt_version text NOT NULL,
  model text NOT NULL,
  sources text[] NOT NULL,
  tools text[] NOT NULL,
  triggers text[] NOT NULL,
  quota_runs_per_day int NOT NULL,
  money_limit numeric(18,2),
  output_schema text NOT NULL,
  stop_conditions text[] NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, key)
);

CREATE TABLE ai_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  agent_key text NOT NULL,
  requested_by text NOT NULL,
  question text,
  input_redacted jsonb,
  input_chars int NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled','stopped_budget')),
  output jsonb,
  flags text[] NOT NULL DEFAULT '{}',
  tool_calls jsonb NOT NULL DEFAULT '[]'::jsonb,
  cost_vnd int NOT NULL DEFAULT 0,
  idempotency_key text,
  user_decision text,
  created_at timestamptz NOT NULL,
  finished_at timestamptz,
  error text,
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE exports (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL,
  filters jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','ready','denied','expired','failed')),
  row_count int,
  document_id text,
  requested_by text NOT NULL,
  denied_reason text,
  created_at timestamptz NOT NULL,
  expires_at timestamptz,
  downloaded_at timestamptz
);

-- Tài khoản nhận/merchant của nhà cung cấp → tenant + pháp nhân (để webhook xác định doanh nghiệp, kiểm tra merchant account).
-- Bảng hệ thống (webhook đến trước khi biết tenant).
CREATE TABLE provider_accounts (
  provider text NOT NULL,
  merchant_account text NOT NULL,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  receiving_account_id text,
  status text NOT NULL DEFAULT 'active',
  PRIMARY KEY (provider, merchant_account)
);

-- "Hệ thống bên ngoài" mô phỏng (sandbox): ghi lại phía nhà cung cấp đã xử lý request_key nào, để tra cứu sau timeout
-- (mô phỏng tình huống đã thực hiện nhưng mất phản hồi, AC09/AC29/AC31/AC33). Không có ở chế độ live.
CREATE TABLE sandbox_external (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  connector text NOT NULL,
  operation text NOT NULL,
  request_key text NOT NULL,
  external_id text NOT NULL,
  state text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, connector, request_key)
);
