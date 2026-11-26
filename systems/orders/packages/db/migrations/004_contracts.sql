-- migration 004 · mẫu hợp đồng, hợp đồng/phụ lục, phiên bản, ký, bằng chứng, nghĩa vụ, tài liệu
-- Bản đã ký giữ nguyên; duyệt gắn hash; ký đủ KHÔNG đồng nghĩa đang hiệu lực (đặc tả mục 5, 6).

CREATE TABLE contract_templates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  deal_type text NOT NULL,
  party_kind text NOT NULL DEFAULT 'organization',
  language text NOT NULL DEFAULT 'vi',
  current_version_id text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  owner_member_id text,
  UNIQUE (tenant_id, code)
);

CREATE TABLE template_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  template_id text NOT NULL REFERENCES contract_templates(id),
  version int NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','pending_approval','approved','retired')),
  variables jsonb NOT NULL,
  clauses jsonb NOT NULL,
  effective_from date,
  content_hash text NOT NULL,
  change_note text,
  approved_by text,
  approved_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  edit_version int NOT NULL DEFAULT 1,
  UNIQUE (template_id, version)
);

CREATE TABLE contracts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  kind text NOT NULL DEFAULT 'contract' CHECK (kind IN ('contract','amendment')),
  parent_contract_id text REFERENCES contracts(id),
  customer_id text NOT NULL REFERENCES customers(id),
  currency text NOT NULL DEFAULT 'VND',
  title text NOT NULL,
  owner_member_id text REFERENCES members(id),
  template_id text REFERENCES contract_templates(id),
  current_version_id text,
  signed_version_id text,
  legal_status text NOT NULL DEFAULT 'draft',
  effective_status text NOT NULL DEFAULT 'not_effective' CHECK (effective_status IN ('not_effective','pending_conditions','effective','terminated')),
  effective_from date,
  effective_rule jsonb NOT NULL DEFAULT '{}'::jsonb,
  effective_set_by text,
  effective_set_at timestamptz,
  dataset text NOT NULL DEFAULT 'LIVE' CHECK (dataset IN ('DEMO-A','SCENARIO','LIVE')),
  is_demo boolean NOT NULL DEFAULT false,
  search_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  CHECK (kind = 'contract' OR parent_contract_id IS NOT NULL),
  CHECK (effective_status <> 'effective' OR signed_version_id IS NOT NULL)
);

-- Quan hệ hợp đồng ↔ đơn (MVP 1-1; cấu trúc sẵn cho nhiều đơn, cùng tenant/pháp nhân/tiền tệ; không cộng trùng tổng).
CREATE TABLE contract_orders (
  tenant_id text NOT NULL REFERENCES tenants(id),
  contract_id text NOT NULL REFERENCES contracts(id),
  order_id text NOT NULL REFERENCES orders(id),
  PRIMARY KEY (contract_id, order_id)
);
CREATE INDEX contract_orders_order ON contract_orders (tenant_id, order_id);

CREATE TABLE contract_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  contract_id text NOT NULL REFERENCES contracts(id),
  version int NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','pending_approval','changes_requested','approved','signing','signed','rejected','expired','revoked','superseded')),
  template_version_id text REFERENCES template_versions(id),
  content jsonb NOT NULL,
  content_hash text NOT NULL,
  -- Tệp kết xuất để ký (bất biến sau khi gửi duyệt) và hash byte của nó.
  document_id text,
  document_hash text,
  ai_draft boolean NOT NULL DEFAULT false,
  ai_sources jsonb,
  edit_version int NOT NULL DEFAULT 1,
  change_summary text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  submitted_at timestamptz,
  approved_at timestamptz,
  approved_hash text,
  approval_id text,
  superseded_by text,
  UNIQUE (contract_id, version),
  CHECK (status NOT IN ('approved','signing','signed') OR approved_hash = content_hash)
);

CREATE TABLE signature_envelopes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  contract_version_id text NOT NULL REFERENCES contract_versions(id),
  content_hash text NOT NULL,
  document_hash text,
  provider text NOT NULL,
  provider_request_key text NOT NULL UNIQUE,
  external_id text,
  method text NOT NULL CHECK (method IN ('e_acceptance','e_signature','digital_signature','offline_upload')),
  status text NOT NULL CHECK (status IN ('creating','unknown','sent','partially_signed','completed','declined','expired','voided','failed')),
  sequential boolean NOT NULL DEFAULT true,
  deadline timestamptz,
  sent_at timestamptz,
  completed_at timestamptz,
  voided_at timestamptz,
  void_reason text,
  last_checked_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);
CREATE INDEX envelopes_version_idx ON signature_envelopes (tenant_id, contract_version_id);

CREATE TABLE envelope_signers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  envelope_id text NOT NULL REFERENCES signature_envelopes(id),
  seq int NOT NULL,
  party_role text NOT NULL CHECK (party_role IN ('seller','buyer','witness')),
  required boolean NOT NULL DEFAULT true,
  name text NOT NULL,
  title text,
  email_masked text,
  contact_id text,
  member_id text,
  authority_verified boolean NOT NULL DEFAULT false,
  authority_ref text,
  verified_by text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','signed','declined')),
  signed_at timestamptz,
  decline_reason text,
  UNIQUE (envelope_id, seq)
);

CREATE TABLE signature_evidence (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  envelope_id text NOT NULL REFERENCES signature_envelopes(id),
  provider_id text,
  document_hash text NOT NULL,
  expected_hash text NOT NULL,
  document_id text,
  verification_status text NOT NULL CHECK (verification_status IN ('pending','valid','hash_mismatch','quarantined','incomplete_signers')),
  evidence_ref text,
  timestamps jsonb NOT NULL DEFAULT '{}'::jsonb,
  checked_by text,
  verified_at timestamptz,
  created_at timestamptz NOT NULL
);

-- Callback ký: lưu mọi sự kiện (kể cả trùng, đến muộn của envelope đã thu hồi) kèm kết quả xử lý. Append-only.
CREATE TABLE signature_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  envelope_id text,
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload_redacted jsonb NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('applied','duplicate','ignored_revoked','ignored_stale','quarantined','incomplete','rejected')),
  note text,
  received_at timestamptz NOT NULL,
  UNIQUE (provider, event_id)
);

CREATE TABLE contract_obligations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  contract_id text NOT NULL REFERENCES contracts(id),
  contract_version_id text REFERENCES contract_versions(id),
  key text NOT NULL,
  title text NOT NULL,
  due_date date,
  owner_label text,
  owner_member_id text,
  status text NOT NULL DEFAULT 'not_due' CHECK (status IN ('preparing','not_due','due','done','overdue','waived')),
  evidence_ref text,
  created_at timestamptz NOT NULL
);

-- Tài liệu/tệp: hash, quét, ACL theo đối tượng, legal hold (xoá logic không xoá chứng từ đang giữ).
CREATE TABLE documents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text,
  kind text NOT NULL CHECK (kind IN ('contract_render','signed_file','signature_evidence','statement','transfer_screenshot','invoice_pdf','invoice_xml','cash_voucher','dispute_evidence','export','other')),
  object_type text NOT NULL,
  object_id text NOT NULL,
  file_name text NOT NULL,
  mime text NOT NULL,
  size_bytes int NOT NULL,
  sha256 text NOT NULL,
  storage_key text NOT NULL,
  scan_status text NOT NULL DEFAULT 'clean' CHECK (scan_status IN ('pending','clean','blocked')),
  quarantined boolean NOT NULL DEFAULT false,
  legal_hold boolean NOT NULL DEFAULT false,
  retention_policy text,
  is_simulated boolean NOT NULL DEFAULT true,
  uploaded_by text,
  created_at timestamptz NOT NULL,
  deleted_at timestamptz
);
CREATE INDEX documents_object_idx ON documents (tenant_id, object_type, object_id);
