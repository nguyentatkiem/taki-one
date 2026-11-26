-- migration 005 · tài khoản nhận, lịch thu, yêu cầu thu, giao dịch nguồn, khoản thu, phân bổ, hoàn, tranh chấp,
-- nhập sao kê, payout cổng thu, đối soát, ngoại lệ, nhắc thu, chốt kỳ. Đặc tả mục 7-10, 14.
-- Bất biến tiền được kiểm tra ở domain service (khoá dòng) VÀ ở DB (constraint trigger hoãn tới commit).

CREATE TABLE receiving_accounts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  purpose text NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  current_version_id text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  UNIQUE (tenant_id, code)
);

-- Thông tin tài khoản nhận: chỉ lưu bản che + tham chiếu kho bí mật; đổi tài khoản cần xác minh độc lập + duyệt MFA (AC16).
CREATE TABLE receiving_account_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  account_id text NOT NULL REFERENCES receiving_accounts(id),
  version int NOT NULL,
  bank_name text NOT NULL,
  account_name text NOT NULL,
  account_no_masked text NOT NULL,
  secret_ref text,
  is_simulated boolean NOT NULL DEFAULT true,
  status text NOT NULL CHECK (status IN ('proposed','verified','pending_approval','active','superseded','rejected')),
  proposed_by text NOT NULL,
  proposed_at timestamptz NOT NULL,
  verification jsonb,
  verified_by text,
  verified_at timestamptz,
  approved_by text,
  approval_id text,
  activated_at timestamptz,
  reason text,
  UNIQUE (account_id, version),
  CHECK (verified_by IS NULL OR verified_by <> proposed_by),
  CHECK (status <> 'active' OR (verified_by IS NOT NULL AND approved_by IS NOT NULL AND approved_by <> proposed_by))
);

CREATE TABLE payment_schedule_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_id text NOT NULL REFERENCES orders(id),
  version int NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','pending_approval','active','superseded','cancelled')),
  total numeric(18,2) NOT NULL,
  reason text,
  based_on_order_version int,
  adjustment_id text,
  mapping jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  approved_by text,
  approval_id text,
  activated_at timestamptz,
  UNIQUE (order_id, version)
);
CREATE UNIQUE INDEX schedule_one_active ON payment_schedule_versions (order_id) WHERE status = 'active';

CREATE TABLE installments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  schedule_version_id text NOT NULL REFERENCES payment_schedule_versions(id),
  order_id text NOT NULL REFERENCES orders(id),
  seq int NOT NULL,
  group_no int NOT NULL DEFAULT 1,
  label text NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  -- Đợt gắn nghiệm thu chưa có ngày: due_date NULL → "Chưa xác định hạn", không vào quá hạn (AC15).
  due_date date,
  trigger_kind text NOT NULL DEFAULT 'date' CHECK (trigger_kind IN ('date','signing','milestone','acceptance')),
  trigger_ref text,
  trigger_met_at timestamptz,
  due_rule text,
  UNIQUE (schedule_version_id, seq)
);
CREATE INDEX installments_order_idx ON installments (tenant_id, order_id);

CREATE TABLE payment_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  order_id text NOT NULL REFERENCES orders(id),
  installment_ids text[] NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'VND',
  receiving_account_version_id text NOT NULL REFERENCES receiving_account_versions(id),
  reference text NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','active','fulfilled','expired','revoked','superseded')),
  channels text[] NOT NULL DEFAULT '{}',
  supersedes_id text,
  revoke_reason text,
  revoked_at timestamptz,
  revoked_by text,
  dataset text NOT NULL DEFAULT 'LIVE',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Nguồn tiền: giao dịch ngân hàng/cổng thu. Một giao dịch nguồn chỉ ghi một lần (identity nguồn, AC20).
CREATE TABLE provider_transactions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  provider text NOT NULL,
  merchant_account text NOT NULL,
  external_transaction_id text NOT NULL,
  id_kind text NOT NULL DEFAULT 'provider' CHECK (id_kind IN ('provider','fingerprint')),
  kind text NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment','payout','fee','refund','chargeback')),
  direction text NOT NULL DEFAULT 'in' CHECK (direction IN ('in','out')),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'VND',
  fee numeric(18,2) NOT NULL DEFAULT 0,
  txn_date date NOT NULL,
  booked_at timestamptz,
  description text,
  reference text,
  counterparty_masked text,
  provider_state text NOT NULL DEFAULT 'succeeded',
  provider_state_at timestamptz,
  import_batch_id text,
  payout_id text,
  dataset text NOT NULL DEFAULT 'LIVE',
  created_at timestamptz NOT NULL,
  UNIQUE (provider, merchant_account, external_transaction_id)
);

-- Bằng chứng gắn giao dịch nguồn (webhook, dòng sao kê, tra cứu API, phiếu...). Nhiều bằng chứng → một giao dịch. Append-only.
CREATE TABLE transaction_evidence (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  provider_transaction_id text REFERENCES provider_transactions(id),
  receipt_id text,
  source_kind text NOT NULL CHECK (source_kind IN ('webhook','statement','api_query','cash_voucher','customer_screenshot','redirect_return')),
  source_ref text NOT NULL,
  trusted boolean NOT NULL,
  note text,
  received_at timestamptz NOT NULL,
  UNIQUE (tenant_id, source_kind, source_ref)
);

CREATE TABLE receipts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  provider_transaction_id text UNIQUE REFERENCES provider_transactions(id),
  customer_id text REFERENCES customers(id),
  order_hint_id text,
  receiving_account_version_id text,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'VND',
  txn_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('pending_verification','confirmed','reversed','rejected')),
  source_kind text NOT NULL CHECK (source_kind IN ('bank_statement','gateway','customer_notice','cash_voucher','manual')),
  gateway_fee numeric(18,2) NOT NULL DEFAULT 0,
  confirmed_at timestamptz,
  confirmed_by text,
  reversal_reason text,
  reversed_at timestamptz,
  reversed_by text,
  notes text,
  dataset text NOT NULL DEFAULT 'LIVE',
  created_by text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  CHECK (status <> 'confirmed' OR (provider_transaction_id IS NOT NULL OR source_kind = 'cash_voucher')),
  CHECK (status <> 'confirmed' OR confirmed_at IS NOT NULL)
);

-- Phân bổ = sổ bút toán: allocate (+), reverse (−, tham chiếu bản gốc), refund (−, gắn yêu cầu hoàn). Không xoá, không sửa số tiền.
CREATE TABLE allocations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  receipt_id text NOT NULL REFERENCES receipts(id),
  order_id text NOT NULL REFERENCES orders(id),
  installment_id text,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('allocate','reverse','refund')),
  status text NOT NULL CHECK (status IN ('proposed','posted','rejected')),
  reversal_of_id text REFERENCES allocations(id),
  refund_request_id text,
  transfer_group_id text,
  reason text,
  effective_date date NOT NULL,
  proposed_by text NOT NULL,
  posted_by text,
  approval_id text,
  dataset text NOT NULL DEFAULT 'LIVE',
  created_at timestamptz NOT NULL,
  posted_at timestamptz,
  UNIQUE (tenant_id, code),
  CHECK (entry_type <> 'reverse' OR reversal_of_id IS NOT NULL),
  CHECK (entry_type <> 'refund' OR refund_request_id IS NOT NULL),
  CHECK (entry_type = 'allocate' OR status = 'posted')
);
CREATE INDEX allocations_receipt_idx ON allocations (tenant_id, receipt_id);
CREATE INDEX allocations_order_idx ON allocations (tenant_id, order_id);
CREATE UNIQUE INDEX allocations_one_reversal ON allocations (reversal_of_id) WHERE entry_type = 'reverse';

CREATE TABLE refund_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  receipt_id text NOT NULL REFERENCES receipts(id),
  order_id text REFERENCES orders(id),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL,
  reason text NOT NULL,
  reduce_obligation boolean NOT NULL DEFAULT false,
  adjustment_id text,
  beneficiary_ref text NOT NULL,
  beneficiary_masked text NOT NULL,
  beneficiary_verified boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('draft','pending_approval','approved','processing','unknown','succeeded','failed','rejected','cancelled')),
  approval_id text,
  idempotency_key text NOT NULL,
  provider text,
  provider_request_key text NOT NULL UNIQUE,
  external_refund_id text,
  requested_by text NOT NULL,
  approved_by text,
  executed_by text,
  executed_at timestamptz,
  completed_at timestamptz,
  failure_reason text,
  last_checked_at timestamptz,
  dataset text NOT NULL DEFAULT 'LIVE',
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CHECK (executed_by IS NULL OR (executed_by <> approved_by AND executed_by IS NOT NULL))
);

CREATE TABLE disputes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  order_id text NOT NULL REFERENCES orders(id),
  receipt_id text REFERENCES receipts(id),
  kind text NOT NULL DEFAULT 'dispute' CHECK (kind IN ('dispute','chargeback')),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  status text NOT NULL CHECK (status IN ('open','reviewing','resolved_customer','resolved_merchant','chargeback','closed')),
  reason text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  due_date date,
  owner_member_id text,
  pause_reminders boolean NOT NULL DEFAULT true,
  pause_fulfillment boolean NOT NULL DEFAULT false,
  resolution text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  dataset text NOT NULL DEFAULT 'LIVE',
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE import_batches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  provider text NOT NULL,
  merchant_account text NOT NULL,
  file_name text NOT NULL,
  file_sha text NOT NULL,
  status text NOT NULL CHECK (status IN ('uploaded','validated','committed','rejected')),
  rows_total int NOT NULL DEFAULT 0,
  rows_valid int NOT NULL DEFAULT 0,
  rows_duplicate int NOT NULL DEFAULT 0,
  rows_error int NOT NULL DEFAULT 0,
  rows_collision int NOT NULL DEFAULT 0,
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  uploaded_by text NOT NULL,
  committed_by text,
  committed_at timestamptz,
  created_at timestamptz NOT NULL,
  dataset text NOT NULL DEFAULT 'LIVE',
  UNIQUE (tenant_id, code)
);

CREATE TABLE import_rows (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  batch_id text NOT NULL REFERENCES import_batches(id),
  line_no int NOT NULL,
  raw jsonb NOT NULL,
  txn_date date,
  amount numeric(18,2),
  description text,
  external_id text,
  fingerprint text,
  status text NOT NULL CHECK (status IN ('valid','duplicate','error','collision','committed')),
  error text,
  provider_transaction_id text,
  UNIQUE (batch_id, line_no)
);

-- Payout cổng thu: tổng khách trả − phí − hoàn ± điều chỉnh = tiền ngân hàng nhận (đối soát lớp 2, AC25).
CREATE TABLE payouts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  provider text NOT NULL,
  gross numeric(18,2) NOT NULL,
  fees numeric(18,2) NOT NULL DEFAULT 0,
  refunds numeric(18,2) NOT NULL DEFAULT 0,
  adjustments numeric(18,2) NOT NULL DEFAULT 0,
  net numeric(18,2) NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  payout_date date NOT NULL,
  bank_transaction_id text REFERENCES provider_transactions(id),
  status text NOT NULL CHECK (status IN ('expected','received','matched','missing','mismatch')),
  dataset text NOT NULL DEFAULT 'LIVE',
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code),
  CHECK (net = gross - fees - refunds + adjustments)
);

CREATE TABLE reconciliation_batches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('customer_receipts','gateway_payout','bank_statement')),
  period_from date NOT NULL,
  period_to date NOT NULL,
  opening_total numeric(18,2) NOT NULL DEFAULT 0,
  closing_total numeric(18,2) NOT NULL DEFAULT 0,
  matched_total numeric(18,2) NOT NULL DEFAULT 0,
  unmatched_total numeric(18,2) NOT NULL DEFAULT 0,
  fee_total numeric(18,2) NOT NULL DEFAULT 0,
  difference numeric(18,2) NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('open','in_review','approved','reopened','closed','cancelled')),
  snapshot jsonb,
  created_by text NOT NULL,
  approved_by text,
  created_at timestamptz NOT NULL,
  closed_at timestamptz,
  dataset text NOT NULL DEFAULT 'LIVE',
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  CHECK (approved_by IS NULL OR approved_by <> created_by)
);

CREATE TABLE reconciliation_lines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  batch_id text NOT NULL REFERENCES reconciliation_batches(id),
  layer text NOT NULL CHECK (layer IN ('customer','payout')),
  provider_transaction_id text,
  receipt_id text,
  payout_id text,
  label text NOT NULL,
  amount numeric(18,2) NOT NULL,
  status text NOT NULL CHECK (status IN ('matched','candidate','unmatched','fee','difference','approved')),
  match_rule text,
  note text,
  created_at timestamptz NOT NULL
);

-- Hàng chờ ngoại lệ (M22): owner, hạn, bằng chứng, trao đổi, kết quả. Không gán theo tên gần giống.
CREATE TABLE recon_exceptions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('unknown_customer','amount_mismatch','duplicate_suspect','missing_payout','pending_source','fingerprint_collision','late_event')),
  title text NOT NULL,
  amount numeric(18,2),
  provider_transaction_id text,
  receipt_id text,
  import_row_id text,
  payout_id text,
  status text NOT NULL CHECK (status IN ('open','assigned','investigating','resolved','dismissed')),
  owner_member_id text,
  owner_label text,
  due_at timestamptz,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  comments jsonb NOT NULL DEFAULT '[]'::jsonb,
  resolution text,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolved_by text,
  dataset text NOT NULL DEFAULT 'LIVE',
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE reminder_policies (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  version int NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','active','superseded')),
  channels text[] NOT NULL,
  max_per_week int NOT NULL,
  min_days_between int NOT NULL,
  stop_on_dispute boolean NOT NULL DEFAULT true,
  stop_on_paid boolean NOT NULL DEFAULT true,
  quiet_hours text,
  auto_enabled boolean NOT NULL DEFAULT false,
  approved_by text,
  created_at timestamptz NOT NULL
);

-- Nhắc thu: kiểm tra lại số dư, người nhận, quyền liên hệ, tranh chấp, tần suất NGAY TRƯỚC KHI GỬI; dedupe_key chống gửi lặp do retry.
CREATE TABLE reminders (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL,
  code text NOT NULL,
  order_id text NOT NULL REFERENCES orders(id),
  installment_ids text[] NOT NULL DEFAULT '{}',
  amount_snapshot numeric(18,2) NOT NULL,
  channel text NOT NULL,
  recipient_contact_id text,
  template_key text NOT NULL,
  scheduled_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','pending_approval','scheduled','paused','sent','stopped','cancelled')),
  pause_reason text,
  sent_at timestamptz,
  dedupe_key text NOT NULL,
  approval_id text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  dataset text NOT NULL DEFAULT 'LIVE',
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, dedupe_key),
  UNIQUE (tenant_id, code)
);

-- Chốt ngày/kỳ: snapshot số liệu cho báo cáo và drill-down cùng snapshot (AC39). Sửa sau chốt: điều chỉnh kỳ hoặc mở kỳ có audit.
CREATE TABLE period_closes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text,
  as_of date NOT NULL,
  dataset text NOT NULL,
  status text NOT NULL CHECK (status IN ('closed','reopened')),
  snapshot jsonb NOT NULL,
  definition_version text NOT NULL,
  closed_by text NOT NULL,
  closed_at timestamptz NOT NULL,
  reopened_by text,
  reopened_at timestamptz,
  reopen_reason text
);
CREATE INDEX period_closes_idx ON period_closes (tenant_id, dataset, as_of DESC);

-- Thông báo "Tôi đã chuyển" của khách: chỉ tạo khoản chờ kiểm tra, KHÔNG tạo Receipt Confirmed (AC17).
CREATE TABLE payment_notices (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  payment_request_id text REFERENCES payment_requests(id),
  order_id text NOT NULL REFERENCES orders(id),
  portal_user_id text,
  amount_claimed numeric(18,2) NOT NULL CHECK (amount_claimed > 0),
  note text,
  evidence_document_id text,
  receipt_id text REFERENCES receipts(id),
  created_at timestamptz NOT NULL
);

-- ---------------------------------------------------------------- Bất biến ở DB (hoãn tới commit)

-- Khoản thu: Σ phân bổ (đã ghi + đề xuất) − đảo − hoàn gắn đơn + hoàn thành công + hoàn đang xử lý không gắn đơn ≤ số đã xác nhận;
-- Σ hoàn thành công + đang xử lý ≤ số đã xác nhận. Khoản chờ kiểm tra có số khả dụng 0.
CREATE OR REPLACE FUNCTION taki_receipt_guard(p_receipt text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  cap numeric; used numeric; ref_done numeric; ref_inflight numeric; ref_inflight_unalloc numeric; neg_pair int;
BEGIN
  SELECT CASE WHEN status = 'confirmed' THEN amount ELSE 0 END INTO cap FROM receipts WHERE id = p_receipt;
  IF cap IS NULL THEN RETURN; END IF;
  SELECT COALESCE(sum(CASE WHEN entry_type = 'allocate' AND status IN ('posted','proposed') THEN amount
                           WHEN entry_type IN ('reverse','refund') AND status = 'posted' THEN -amount ELSE 0 END), 0)
    INTO used FROM allocations WHERE receipt_id = p_receipt;
  SELECT COALESCE(sum(amount) FILTER (WHERE status = 'succeeded'), 0),
         COALESCE(sum(amount) FILTER (WHERE status IN ('pending_approval','approved','processing','unknown')), 0),
         COALESCE(sum(amount) FILTER (WHERE status IN ('pending_approval','approved','processing','unknown') AND order_id IS NULL), 0)
    INTO ref_done, ref_inflight, ref_inflight_unalloc FROM refund_requests WHERE receipt_id = p_receipt;
  IF used + ref_done + ref_inflight_unalloc > cap THEN
    RAISE EXCEPTION 'TAKI_INVARIANT: phân bổ vượt số khả dụng của khoản thu % (dùng %, đã hoàn %, giữ chỗ %, xác nhận %)', p_receipt, used, ref_done, ref_inflight_unalloc, cap;
  END IF;
  IF ref_done + ref_inflight > cap THEN
    RAISE EXCEPTION 'TAKI_INVARIANT: hoàn vượt số thu có thể hoàn của khoản thu %', p_receipt;
  END IF;
  -- Từng cặp (khoản thu, đơn): phân bổ ròng không âm và đủ cho hoàn đang giữ chỗ của cặp đó
  SELECT count(*) INTO neg_pair FROM (
    SELECT a.order_id,
           sum(CASE WHEN a.entry_type = 'allocate' AND a.status = 'posted' THEN a.amount WHEN a.entry_type IN ('reverse','refund') THEN -a.amount ELSE 0 END)
           - COALESCE((SELECT sum(r.amount) FROM refund_requests r WHERE r.receipt_id = p_receipt AND r.order_id = a.order_id AND r.status IN ('pending_approval','approved','processing','unknown')), 0) AS net
    FROM allocations a WHERE a.receipt_id = p_receipt AND a.status = 'posted' GROUP BY a.order_id
  ) x WHERE x.net < 0;
  IF neg_pair > 0 THEN
    RAISE EXCEPTION 'TAKI_INVARIANT: phân bổ ròng âm hoặc không đủ cho hoàn đang giữ chỗ (khoản thu %)', p_receipt;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION taki_trg_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.amount <> OLD.amount OR NEW.receipt_id <> OLD.receipt_id OR NEW.order_id <> OLD.order_id OR NEW.entry_type <> OLD.entry_type) THEN
    RAISE EXCEPTION 'TAKI_INVARIANT: không sửa số tiền/khoản thu/đơn của bút toán phân bổ; dùng bút toán đảo';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'posted' AND NEW.status <> 'posted' THEN
    RAISE EXCEPTION 'TAKI_INVARIANT: bút toán đã ghi chỉ điều chỉnh bằng bút toán đảo';
  END IF;
  PERFORM taki_receipt_guard(NEW.receipt_id);
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER allocations_guard AFTER INSERT OR UPDATE ON allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION taki_trg_allocation_guard();

CREATE OR REPLACE FUNCTION taki_trg_refund_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.amount <> OLD.amount OR NEW.receipt_id <> OLD.receipt_id) THEN
    RAISE EXCEPTION 'TAKI_INVARIANT: không sửa số tiền/khoản thu của yêu cầu hoàn; tạo yêu cầu mới';
  END IF;
  PERFORM taki_receipt_guard(NEW.receipt_id);
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER refund_requests_guard AFTER INSERT OR UPDATE ON refund_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION taki_trg_refund_guard();

CREATE OR REPLACE FUNCTION taki_trg_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status IN ('confirmed','reversed') AND (NEW.amount <> OLD.amount OR NEW.currency <> OLD.currency OR NEW.provider_transaction_id IS DISTINCT FROM OLD.provider_transaction_id) THEN
    RAISE EXCEPTION 'TAKI_INVARIANT: không sửa số tiền khoản thu đã xác nhận; dùng bút toán đảo';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'TAKI_INVARIANT: khoản thu đã đảo không khôi phục';
  END IF;
  PERFORM taki_receipt_guard(NEW.id);
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER receipts_guard AFTER UPDATE ON receipts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION taki_trg_receipt_guard();

-- Lịch thu hiệu lực: tổng các đợt = nghĩa vụ hiện tại của đơn (AC14). Kiểm tra lúc commit.
CREATE OR REPLACE FUNCTION taki_schedule_guard(p_order text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  obl numeric; tot numeric; sv text;
BEGIN
  SELECT current_obligation INTO obl FROM orders WHERE id = p_order AND status IN ('confirmed','closed');
  IF obl IS NULL THEN RETURN; END IF;
  SELECT id INTO sv FROM payment_schedule_versions WHERE order_id = p_order AND status = 'active';
  IF sv IS NULL THEN RETURN; END IF;
  SELECT COALESCE(sum(amount), 0) INTO tot FROM installments WHERE schedule_version_id = sv;
  IF tot <> obl THEN
    RAISE EXCEPTION 'TAKI_INVARIANT: tổng lịch thu % khác nghĩa vụ hiện tại % của đơn %', tot, obl, p_order;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION taki_trg_schedule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM taki_schedule_guard(CASE TG_TABLE_NAME WHEN 'orders' THEN to_jsonb(NEW)->>'id' ELSE to_jsonb(NEW)->>'order_id' END);
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER orders_schedule_guard AFTER INSERT OR UPDATE ON orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION taki_trg_schedule_guard();
CREATE CONSTRAINT TRIGGER schedule_versions_guard AFTER INSERT OR UPDATE ON payment_schedule_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION taki_trg_schedule_guard();
CREATE CONSTRAINT TRIGGER installments_guard AFTER INSERT OR UPDATE ON installments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION taki_trg_schedule_guard();
