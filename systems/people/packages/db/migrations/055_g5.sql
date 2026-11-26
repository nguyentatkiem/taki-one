-- TAKI PEOPLE OS · migration 055 · nhóm G5: thưởng/hoa hồng (S26), phê duyệt và khoá lương (S28),
-- chi trả và đối soát ngân hàng (S29), phiếu lương và khiếu nại (S30).

-- Nguồn giao dịch cho hoa hồng (CRM giả lập hoặc tệp nhập): booked / collected / refund tách bạch.
-- Đơn hoàn trả (refund) tham chiếu giao dịch gốc (original_ref) để không trừ hai lần.
-- Đổi owner CRM tạo attribution_version mới có hiệu lực từ attribution_valid_from; bản cũ giữ nguyên.
CREATE TABLE vp_source_transactions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  scheme_id text NOT NULL,
  external_ref text NOT NULL,
  attribution_version int NOT NULL DEFAULT 1,
  attribution_valid_from date NOT NULL,
  attribution_reason text,
  employment_id text NOT NULL,
  txn_kind text NOT NULL CHECK (txn_kind IN ('booked','collected','refund')),
  amount numeric(20,0) NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  period text NOT NULL,
  occurred_on date NOT NULL,
  original_ref text,
  hold boolean NOT NULL DEFAULT false,
  hold_reason text,
  customer_label text,
  import_batch_id text,
  injection_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, external_ref, attribution_version),
  FOREIGN KEY (tenant_id, employment_id) REFERENCES employments (tenant_id, id)
);
CREATE INDEX vp_src_scheme_period_idx ON vp_source_transactions (tenant_id, scheme_id, period);

-- Mô phỏng thưởng/hoa hồng: kết quả included/excluded có lý do, hash kết quả (duyệt bind vào hash).
CREATE TABLE bonus_simulations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  scheme_id text NOT NULL,
  scheme_revision int NOT NULL,
  period text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  results jsonb NOT NULL,
  totals jsonb NOT NULL,
  result_hash text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- Lô duyệt khoản biến đổi: khoá snapshot earning (id + số tiền + version), kỳ chi được chọn.
CREATE TABLE variable_pay_batches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  scheme_id text NOT NULL,
  period text NOT NULL,
  payout_period text NOT NULL,
  simulation_id text,
  earning_event_ids text[] NOT NULL,
  snapshot jsonb NOT NULL,
  snapshot_hash text NOT NULL,
  total_amount numeric(20,2) NOT NULL,
  item_count int NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','invalidated')),
  approval_id text,
  note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  decided_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

ALTER TABLE earning_events ADD COLUMN IF NOT EXISTS payout_period text;
ALTER TABLE earning_events ADD COLUMN IF NOT EXISTS vp_batch_id text;
ALTER TABLE earning_events ADD COLUMN IF NOT EXISTS simulation_id text;
ALTER TABLE earning_events ADD COLUMN IF NOT EXISTS source_txn_refs text[];

-- Lô chi trả: regular (từ bảng lương khoá) hoặc retry (lần chi mới cho dòng thất bại/bị thay thế, cần approval payment_retry).
ALTER TABLE payment_batches ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'regular';

-- Dòng chi: hồ sơ đối soát (người phụ trách, hạn), quan sát gần nhất, lý do khoá xuất, approval lần chi mới.
ALTER TABLE payment_instructions ADD COLUMN IF NOT EXISTS review_owner text;
ALTER TABLE payment_instructions ADD COLUMN IF NOT EXISTS review_due_at timestamptz;
ALTER TABLE payment_instructions ADD COLUMN IF NOT EXISTS last_observation_id text;
ALTER TABLE payment_instructions ADD COLUMN IF NOT EXISTS blocked_reason text;
ALTER TABLE payment_instructions ADD COLUMN IF NOT EXISTS approval_id text;

ALTER TABLE reconciliations ADD COLUMN IF NOT EXISTS evidence text;

-- Tệp xuất ngân hàng: nội dung lưu có phân loại restricted, checksum, tổng dòng/tổng tiền, người xuất, hạn tải ngắn.
-- Tệp bị thay thế (superseded) khi người nhận đổi sau duyệt (P06) hoặc khi tạo lần chi mới.
CREATE TABLE payment_exports (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  batch_id text NOT NULL,
  file_id text NOT NULL,
  seq int NOT NULL,
  bank_schema text NOT NULL,
  content text NOT NULL,
  checksum text NOT NULL,
  line_count int NOT NULL,
  total_amount numeric(20,0) NOT NULL,
  instruction_ids text[] NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','expired')),
  superseded_reason text,
  exported_by text NOT NULL,
  exported_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  downloaded_at timestamptz,
  download_count int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, batch_id, seq)
);

-- Kết quả so khớp từng dòng sao kê (preview/commit): exact / needs_review / no_match / duplicate / invalid.
CREATE TABLE payment_import_rows (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  import_id text NOT NULL,
  row_no int NOT NULL,
  observation_id text,
  external_ref text,
  payment_ref text,
  instruction_id text,
  match_kind text NOT NULL CHECK (match_kind IN ('exact','needs_review','no_match','duplicate','invalid')),
  outcome text NOT NULL,
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

-- Đợt phát phiếu lương theo phiên bản run (initial) hoặc phiên bản điều chỉnh (revision).
CREATE TABLE payslip_publications (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  run_id text NOT NULL,
  run_hash text NOT NULL,
  kind text NOT NULL DEFAULT 'initial' CHECK (kind IN ('initial','revision')),
  payslip_count int NOT NULL,
  published_by text NOT NULL,
  published_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

ALTER TABLE payslips ADD COLUMN IF NOT EXISTS publication_id text;
ALTER TABLE payslips ADD COLUMN IF NOT EXISTS adjustment_id text;
ALTER TABLE payslips ADD COLUMN IF NOT EXISTS previous_version_id text;
ALTER TABLE payslips ADD COLUMN IF NOT EXISTS revision_reason text;
ALTER TABLE payslips ADD COLUMN IF NOT EXISTS delta_net numeric(20,2);

-- Lịch sử trao đổi của khiếu nại (append); nội dung là dữ liệu không đáng tin, chỉ gắn cờ injection.
CREATE TABLE ticket_messages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  ticket_id text NOT NULL,
  author_id text NOT NULL,
  author_kind text NOT NULL CHECK (author_kind IN ('employee','cb','system')),
  body text NOT NULL,
  status_after text,
  injection_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES payroll_tickets (tenant_id, id)
);
CREATE INDEX ticket_messages_idx ON ticket_messages (tenant_id, ticket_id, created_at);

ALTER TABLE payroll_tickets ADD COLUMN IF NOT EXISTS injection_flags jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE payroll_tickets ADD COLUMN IF NOT EXISTS due_at timestamptz;

SELECT taki_enable_rls();
