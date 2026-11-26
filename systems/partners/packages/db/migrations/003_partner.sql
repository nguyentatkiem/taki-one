-- migration 003 · nghiệp vụ App 10 Đối tác · CTV · Affiliate (đặc tả mục 3 đến 13, 16).
-- Quy ước: tiền bigint đơn vị nhỏ nhất + currency; tỷ lệ basis points; thời điểm timestamptz UTC; kỳ đối soát theo Asia/Ho_Chi_Minh.
-- CRM sở hữu khách/lead/sales owner; App 05 sở hữu đơn, dòng hàng, thu, hoàn, chi; App 10 sở hữu referral, attribution, chính sách và sổ hoa hồng.
-- Ở đây chỉ lưu SNAPSHOT tối thiểu nhận từ nguồn chuẩn (không tự tạo đơn hay tiền thu).

CREATE FUNCTION taki_raise(msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'TAKI_INVARIANT: %', msg; END $$;

-- Mã hiển thị tăng dần theo loại (P-005, AP-002, PB-002...).
CREATE TABLE code_sequences (
  tenant_id text NOT NULL REFERENCES tenants(id),
  prefix text NOT NULL,
  last_value int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, prefix)
);

-- ===================================================================== Chương trình, chính sách, thoả thuận
CREATE TABLE programs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  products text[] NOT NULL DEFAULT '{}',
  audience text[] NOT NULL DEFAULT '{}',
  regions text NOT NULL DEFAULT 'Toàn quốc',
  currency text NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
  starts_on date,
  ends_on date,
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','active','paused','ended')),
  owner_member_id text REFERENCES members(id),
  landing_hosts text[] NOT NULL DEFAULT '{}',
  restricted_channels text[] NOT NULL DEFAULT '{}',
  new_customer_rule text,
  repurchase_rule text,
  payout_condition text,
  note text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- PolicyVersion: rule_json có schema (rate_bps, base, exclude, priority, lead_protection_days, click_window_days, rounding, cap...).
-- Chỉ một phiên bản hiệu lực cho cùng scope_key tại một thời điểm (trigger chặn chồng). Đơn đã khoá ghim policy_version_id.
CREATE TABLE policy_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  policy_code text NOT NULL,
  version int NOT NULL,
  program_id text NOT NULL REFERENCES programs(id),
  scope_key text NOT NULL,
  title text NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','review','scheduled','active','retired','rejected')),
  rule_json jsonb NOT NULL,
  content_hash text NOT NULL,
  effective_from timestamptz,
  effective_to timestamptz,
  demo_only boolean NOT NULL DEFAULT true,
  proposed_by text REFERENCES members(id),
  approved_by text REFERENCES members(id),
  approved_at timestamptz,
  change_note text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  row_version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, policy_code, version),
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to > effective_from)
);

CREATE FUNCTION taki_policy_no_overlap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state IN ('scheduled','active') THEN
    IF NEW.effective_from IS NULL THEN PERFORM taki_raise('Phiên bản lên lịch/hiệu lực phải có effective_from'); END IF;
    IF EXISTS (
      SELECT 1 FROM policy_versions p
      WHERE p.tenant_id = NEW.tenant_id AND p.scope_key = NEW.scope_key AND p.id <> NEW.id AND p.state IN ('scheduled','active')
        AND tstzrange(p.effective_from, p.effective_to, '[)') && tstzrange(NEW.effective_from, NEW.effective_to, '[)')
    ) THEN
      PERFORM taki_raise('Hai phiên bản chính sách hiệu lực chồng nhau cùng phạm vi');
    END IF;
  END IF;
  -- Nội dung phiên bản đã phát hành không sửa (chỉ được kết thúc hiệu lực)
  IF TG_OP = 'UPDATE' AND OLD.state IN ('scheduled','active','retired') AND (NEW.rule_json IS DISTINCT FROM OLD.rule_json OR NEW.content_hash IS DISTINCT FROM OLD.content_hash) THEN
    PERFORM taki_raise('Không sửa nội dung phiên bản chính sách đã phát hành; tạo phiên bản mới');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER policy_no_overlap BEFORE INSERT OR UPDATE ON policy_versions FOR EACH ROW EXECUTE FUNCTION taki_policy_no_overlap();

CREATE TABLE tier_rules (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  program_id text NOT NULL REFERENCES programs(id),
  tier text NOT NULL,
  rank int NOT NULL,
  min_basis_minor bigint CHECK (min_basis_minor >= 0),
  rate_bps int CHECK (rate_bps BETWEEN 0 AND 10000),
  bonus_rule_id text,
  bonus_minor bigint CHECK (bonus_minor >= 0),
  bonus_cap_minor bigint,
  note text,
  demo_only boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, program_id, tier)
);

-- Cấp kỳ trước áp dụng kỳ sau; đã chốt thì không thay rate hồi tố (AC10).
CREATE TABLE partner_tiers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  partner_id text NOT NULL,
  program_id text NOT NULL REFERENCES programs(id),
  basis_period text NOT NULL,
  applies_to_period text NOT NULL,
  tier text NOT NULL,
  basis_minor bigint NOT NULL,
  locked_at timestamptz,
  adjustment_note text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, partner_id, program_id, applies_to_period)
);

CREATE TABLE agreements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  version int NOT NULL,
  program_id text REFERENCES programs(id),
  title text NOT NULL,
  body text NOT NULL,
  content_hash text NOT NULL,
  material_change boolean NOT NULL DEFAULT false,
  state text NOT NULL CHECK (state IN ('draft','active','superseded')),
  effective_from timestamptz,
  source_ref text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code, version)
);

-- ===================================================================== Đối tác, hồ sơ, membership
CREATE TABLE partners (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('company','collaborator','affiliate')),
  legal_name text,
  owner_member_id text REFERENCES members(id),
  status text NOT NULL CHECK (status IN ('pending','active','suspended','terminated')),
  identity_ref text,
  contact_masked text,
  channels text[] NOT NULL DEFAULT '{}',
  display_consent boolean NOT NULL DEFAULT false,
  application_id text,
  search_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

CREATE TABLE partner_applications (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('individual','company')),
  partner_type text NOT NULL CHECK (partner_type IN ('company','collaborator','affiliate')),
  applicant_name text NOT NULL,
  contact_ref text,
  contact_masked text,
  channel text,
  channels text[] NOT NULL DEFAULT '{}',
  purpose text,
  program_id text REFERENCES programs(id),
  consent_ref text,
  consent_at timestamptz,
  state text NOT NULL CHECK (state IN ('draft','submitted','needs_info','approved','rejected')),
  revision int NOT NULL DEFAULT 1,
  sensitive boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','portal','public')),
  author_member_id text REFERENCES members(id),
  reviewer_member_id text REFERENCES members(id),
  decision text,
  decision_reason text,
  decided_at timestamptz,
  duplicate_signals jsonb NOT NULL DEFAULT '[]'::jsonb,
  info_request text,
  partner_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Ảnh chụp từng revision (bất biến) để duyệt đúng revision (AC05).
CREATE TABLE application_revisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  application_id text NOT NULL REFERENCES partner_applications(id),
  revision int NOT NULL,
  snapshot jsonb NOT NULL,
  content_hash text NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (application_id, revision)
);

CREATE TABLE partner_memberships (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  partner_id text NOT NULL REFERENCES partners(id),
  program_id text NOT NULL REFERENCES programs(id),
  state text NOT NULL CHECK (state IN ('invited','pending','active','suspended','terminated')),
  agreement_code text NOT NULL,
  agreement_version_required int NOT NULL,
  agreement_version_accepted int,
  valid_from date,
  valid_to date,
  tier text,
  owner_member_id text REFERENCES members(id),
  state_reason text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);
CREATE UNIQUE INDEX membership_one_live_per_program ON partner_memberships (tenant_id, partner_id, program_id) WHERE state IN ('invited','pending','active','suspended');

CREATE TABLE membership_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  membership_id text NOT NULL REFERENCES partner_memberships(id),
  from_state text,
  to_state text NOT NULL,
  reason text NOT NULL,
  actor_id text NOT NULL,
  occurred_at timestamptz NOT NULL
);

-- Chấp thuận gắn đúng phiên bản, hash, chủ thể và bằng chứng (bất biến).
CREATE TABLE agreement_acceptances (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  agreement_id text NOT NULL REFERENCES agreements(id),
  agreement_code text NOT NULL,
  agreement_version int NOT NULL,
  content_hash text NOT NULL,
  partner_id text NOT NULL REFERENCES partners(id),
  membership_id text REFERENCES partner_memberships(id),
  actor_id text NOT NULL,
  evidence_ref text NOT NULL,
  accepted_at timestamptz NOT NULL,
  UNIQUE (tenant_id, agreement_id, partner_id)
);

-- ===================================================================== Chiến dịch, tài nguyên, link, coupon
CREATE TABLE landings (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  program_id text REFERENCES programs(id),
  title text NOT NULL,
  url text NOT NULL,
  host text NOT NULL,
  allowed boolean NOT NULL DEFAULT true,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','retired')),
  UNIQUE (tenant_id, code)
);

CREATE TABLE campaigns (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  program_id text NOT NULL REFERENCES programs(id),
  name text NOT NULL,
  landing_id text REFERENCES landings(id),
  products text[] NOT NULL DEFAULT '{}',
  audience text,
  starts_on date,
  ends_on date,
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','active','paused','ended')),
  owner_member_id text REFERENCES members(id),
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Tài nguyên bán hàng: nguồn chuẩn ở App 06 (source_ref); thu hồi chặn tải mới và báo người đã dùng.
CREATE TABLE assets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  campaign_id text REFERENCES campaigns(id),
  program_id text REFERENCES programs(id),
  kind text NOT NULL CHECK (kind IN ('image','video','post','faq','message')),
  title text NOT NULL,
  content_version int NOT NULL DEFAULT 1,
  source_ref text,
  body text,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','expired','revoked')),
  expires_on date,
  revoked_at timestamptz,
  revoke_reason text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE asset_usages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  asset_id text NOT NULL REFERENCES assets(id),
  partner_id text NOT NULL REFERENCES partners(id),
  content_version int NOT NULL,
  used_at timestamptz NOT NULL,
  revocation_notified_at timestamptz,
  UNIQUE (tenant_id, asset_id, partner_id, content_version)
);

-- Link: token ngẫu nhiên, KHÔNG chứa email/điện thoại/khoá nội bộ; đích chỉ là landing được phép (AC11).
CREATE TABLE referral_links (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  token text NOT NULL,
  partner_id text NOT NULL REFERENCES partners(id),
  membership_id text NOT NULL REFERENCES partner_memberships(id),
  landing_id text NOT NULL REFERENCES landings(id),
  campaign_id text REFERENCES campaigns(id),
  url text NOT NULL,
  utm jsonb NOT NULL DEFAULT '{}'::jsonb,
  channel_label text,
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','expired','blocked')),
  simulated boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code),
  UNIQUE (token)
);

CREATE TABLE coupons (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  partner_id text NOT NULL REFERENCES partners(id),
  membership_id text NOT NULL REFERENCES partner_memberships(id),
  program_id text NOT NULL REFERENCES programs(id),
  discount_label text NOT NULL,
  products text[] NOT NULL DEFAULT '{}',
  valid_from timestamptz NOT NULL,
  valid_to timestamptz NOT NULL,
  usage_limit int,
  used_count int NOT NULL DEFAULT 0,
  stacking_rule text,
  conditions text,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused','expired','blocked')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Click hợp lệ / lượt truy cập: chỉ ghi định danh khi có consent; thiếu consent ghi "thiếu căn cứ" (AC13).
CREATE TABLE touchpoints (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('click','coupon_applied','utm')),
  link_id text REFERENCES referral_links(id),
  coupon_id text REFERENCES coupons(id),
  partner_id text NOT NULL REFERENCES partners(id),
  membership_id text REFERENCES partner_memberships(id),
  visitor_ref text,
  customer_ref text,
  consent boolean NOT NULL,
  valid boolean NOT NULL,
  invalid_reason text,
  utm jsonb,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL
);
CREATE INDEX touchpoints_customer_idx ON touchpoints (tenant_id, customer_ref, occurred_at DESC);

-- Phiên tracking thiếu consent: chỉ đếm, không định danh.
CREATE TABLE tracking_gaps (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  link_id text REFERENCES referral_links(id),
  reason text NOT NULL,
  occurred_at timestamptz NOT NULL
);

-- ===================================================================== Lead giới thiệu
-- customer_ref là tham chiếu CRM (không bao giờ trả cho đối tác); đối tác chỉ thấy public_result và mã khách che.
CREATE TABLE referrals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  partner_id text NOT NULL REFERENCES partners(id),
  membership_id text NOT NULL REFERENCES partner_memberships(id),
  customer_ref text NOT NULL,
  customer_code text NOT NULL,
  contact_masked text,
  organization text,
  need text,
  channel text,
  consent_ref text NOT NULL,
  evidence_ref text NOT NULL,
  state text NOT NULL CHECK (state IN ('submitted','accepted','needs_review','rejected','expired')),
  public_result text NOT NULL CHECK (public_result IN ('receivable','needs_check','ineligible')),
  crm_lead_ref text,
  sales_owner_member_id text REFERENCES members(id),
  duplicate_of text,
  protected_until timestamptz,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  decided_by text,
  decided_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);
CREATE INDEX referrals_customer_idx ON referrals (tenant_id, customer_ref);

-- Hồ sơ khách CRM tối thiểu để tra trùng phía máy chủ (KHÔNG trả về cổng đối tác).
CREATE TABLE crm_customers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_ref text NOT NULL,
  phone_hash text,
  email_hash text,
  display_masked text NOT NULL,
  sales_owner_member_id text REFERENCES members(id),
  existing_customer boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, customer_ref)
);

CREATE TABLE lead_cases (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  referral_ids text[] NOT NULL,
  order_line_id text,
  signal text NOT NULL,
  protection_note text,
  state text NOT NULL CHECK (state IN ('open','resolved','rejected')),
  decision text,
  decision_reason text,
  reviewer_member_id text REFERENCES members(id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- ===================================================================== Đơn (snapshot từ App 05), thu, hoàn
CREATE TABLE periods (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  cut_off timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('open','closing','finalized')),
  finalized_at timestamptz,
  finalized_by text,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE order_lines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_id text NOT NULL,
  line_no int NOT NULL DEFAULT 1,
  source_revision int NOT NULL DEFAULT 1,
  product_code text NOT NULL,
  product_name text NOT NULL,
  customer_ref text NOT NULL,
  customer_code text NOT NULL,
  eligible_value_minor bigint NOT NULL CHECK (eligible_value_minor >= 0),
  currency text NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
  order_status text NOT NULL CHECK (order_status IN ('confirmed','cancelled')),
  confirmed_at timestamptz NOT NULL,
  -- Snapshot tại order_confirmed_at: policy, membership, attribution (ghim; đổi qua revision + bút toán bù)
  policy_version_id text REFERENCES policy_versions(id),
  rate_bps int CHECK (rate_bps BETWEEN 0 AND 10000),
  attribution_state text NOT NULL CHECK (attribution_state IN ('unresolved','locked','none','pending_review','risk_review')),
  attribution_decision_id text,
  partner_id text REFERENCES partners(id),
  membership_id text REFERENCES partner_memberships(id),
  -- Maturity: nguồn đơn, tiền thu, điều kiện dịch vụ và hết giữ theo policy; hết thời gian đơn thuần không đủ (AC27)
  service_eligible boolean NOT NULL DEFAULT false,
  hold_until timestamptz,
  maturity_note text,
  allocation_state text NOT NULL DEFAULT 'allocated' CHECK (allocation_state IN ('allocated','pending_data')),
  last_receipt_version int NOT NULL DEFAULT 0,
  source_version int NOT NULL DEFAULT 0,
  period_code text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE INDEX order_lines_partner_idx ON order_lines (tenant_id, partner_id);

-- Phân bổ tiền thu đã đối soát cho dòng (App 05). Unique theo sự kiện nguồn + dòng: replay không tính trùng.
CREATE TABLE receipt_allocations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  payment_ref text NOT NULL,
  order_line_id text NOT NULL REFERENCES order_lines(id),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  source_event_id text NOT NULL,
  source_version int NOT NULL,
  reconciled_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  UNIQUE (tenant_id, source_event_id, order_line_id)
);

CREATE TABLE refund_allocations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  refund_ref text NOT NULL,
  order_line_id text NOT NULL REFERENCES order_lines(id),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  source_event_id text NOT NULL,
  source_version int NOT NULL,
  confirmed_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  UNIQUE (tenant_id, source_event_id, order_line_id)
);

-- Inbox sự kiện nguồn (App 05/CRM): chống trùng theo event_id; chờ predecessor khi sai thứ tự (AC21, AC22).
CREATE TABLE source_event_inbox (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  event_id text NOT NULL,
  producer text NOT NULL,
  event_type text NOT NULL,
  aggregate_id text NOT NULL,
  aggregate_version int NOT NULL,
  schema_version text NOT NULL,
  correlation_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('received','processed','duplicate','waiting_predecessor','pending_data','rejected','exception')),
  result jsonb,
  error text,
  processed_at timestamptz,
  attempts int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, event_id)
);
CREATE INDEX source_inbox_agg_idx ON source_event_inbox (tenant_id, aggregate_id, aggregate_version);

-- ===================================================================== Attribution
-- Quyết định bất biến theo revision; dòng trỏ revision hiện hành. Lưu MỌI bằng chứng đã xét (cả bị loại).
CREATE TABLE attribution_decisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_line_id text NOT NULL REFERENCES order_lines(id),
  revision int NOT NULL,
  state text NOT NULL CHECK (state IN ('locked','none','pending_review','risk_review','unresolved')),
  rule text NOT NULL,
  winner_partner_id text REFERENCES partners(id),
  winner_membership_id text REFERENCES partner_memberships(id),
  winner_evidence_id text,
  policy_version_id text REFERENCES policy_versions(id),
  evidence jsonb NOT NULL,
  reason_code text NOT NULL,
  reason text,
  decided_by text NOT NULL,
  decided_at timestamptz NOT NULL,
  supersedes_id text,
  UNIQUE (tenant_id, order_line_id, revision)
);

-- Yêu cầu xem xét sau khoá (coupon/lead tới muộn, khiếu nại): không thay người hưởng trực tiếp (AC12).
CREATE TABLE attribution_reviews (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  order_line_id text NOT NULL REFERENCES order_lines(id),
  requested_partner_id text REFERENCES partners(id),
  evidence jsonb NOT NULL,
  reason text NOT NULL,
  state text NOT NULL CHECK (state IN ('open','resolved','rejected')),
  outcome text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  decided_by text,
  decided_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- ===================================================================== Sổ hoa hồng (append-only) + projection
CREATE TABLE commission_entries (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  partner_id text NOT NULL REFERENCES partners(id),
  order_line_id text REFERENCES order_lines(id),
  policy_version_id text REFERENCES policy_versions(id),
  type text NOT NULL CHECK (type IN ('Earn','Reverse','Release','Reserve','Unreserve','Settle','Recover')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
  from_bucket text CHECK (from_bucket IN ('Holding','Available','Reserved','Paid','Recoverable')),
  to_bucket text CHECK (to_bucket IN ('Holding','Available','Reserved','Paid','Recoverable')),
  source_key text NOT NULL,
  source_ref text,
  target_after_minor bigint,
  period_code text NOT NULL,
  period_of_origin text,
  payout_line_id text,
  adjustment_id text,
  reason text,
  actor_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, source_key),
  UNIQUE (tenant_id, code),
  CHECK (
    (type = 'Earn' AND from_bucket IS NULL AND to_bucket IN ('Holding','Available')) OR
    (type = 'Reverse' AND from_bucket IN ('Holding','Available') AND to_bucket IS NULL) OR
    (type = 'Release' AND from_bucket = 'Holding' AND to_bucket = 'Available') OR
    (type = 'Reserve' AND from_bucket = 'Available' AND to_bucket = 'Reserved') OR
    (type = 'Unreserve' AND from_bucket = 'Reserved' AND to_bucket = 'Available') OR
    (type = 'Settle' AND from_bucket = 'Reserved' AND to_bucket = 'Paid') OR
    (type = 'Recover' AND from_bucket IS NULL AND to_bucket = 'Recoverable')
  )
);
CREATE INDEX commission_entries_partner_idx ON commission_entries (tenant_id, partner_id, occurred_at);
CREATE INDEX commission_entries_line_idx ON commission_entries (tenant_id, order_line_id);

-- Projection số dư theo đối tác và theo dòng: cập nhật CÙNG transaction bằng trigger; CHECK không âm là chốt chặn cuối
-- (reserve đồng thời vượt số dư sẽ vi phạm CHECK và rollback, AC32). Rebuild phải khớp sổ (AC40).
CREATE TABLE partner_balances (
  tenant_id text NOT NULL REFERENCES tenants(id),
  partner_id text NOT NULL REFERENCES partners(id),
  currency text NOT NULL DEFAULT 'VND',
  holding_minor bigint NOT NULL DEFAULT 0 CHECK (holding_minor >= 0),
  available_minor bigint NOT NULL DEFAULT 0 CHECK (available_minor >= 0),
  reserved_minor bigint NOT NULL DEFAULT 0 CHECK (reserved_minor >= 0),
  paid_minor bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  recoverable_minor bigint NOT NULL DEFAULT 0 CHECK (recoverable_minor >= 0),
  gross_earned_minor bigint NOT NULL DEFAULT 0,
  reversed_minor bigint NOT NULL DEFAULT 0,
  recovered_minor bigint NOT NULL DEFAULT 0,
  entry_count int NOT NULL DEFAULT 0,
  version int NOT NULL DEFAULT 0,
  updated_at timestamptz,
  PRIMARY KEY (tenant_id, partner_id)
);

CREATE TABLE line_balances (
  tenant_id text NOT NULL REFERENCES tenants(id),
  order_line_id text NOT NULL REFERENCES order_lines(id),
  partner_id text NOT NULL REFERENCES partners(id),
  holding_minor bigint NOT NULL DEFAULT 0 CHECK (holding_minor >= 0),
  available_minor bigint NOT NULL DEFAULT 0 CHECK (available_minor >= 0),
  reserved_minor bigint NOT NULL DEFAULT 0 CHECK (reserved_minor >= 0),
  paid_minor bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  recoverable_minor bigint NOT NULL DEFAULT 0 CHECK (recoverable_minor >= 0),
  earned_net_minor bigint NOT NULL DEFAULT 0,
  version int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, order_line_id, partner_id)
);

CREATE FUNCTION taki_apply_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  d_h bigint := 0; d_a bigint := 0; d_r bigint := 0; d_p bigint := 0; d_rc bigint := 0;
BEGIN
  IF NEW.from_bucket = 'Holding' THEN d_h := d_h - NEW.amount_minor; END IF;
  IF NEW.from_bucket = 'Available' THEN d_a := d_a - NEW.amount_minor; END IF;
  IF NEW.from_bucket = 'Reserved' THEN d_r := d_r - NEW.amount_minor; END IF;
  IF NEW.from_bucket = 'Paid' THEN d_p := d_p - NEW.amount_minor; END IF;
  IF NEW.to_bucket = 'Holding' THEN d_h := d_h + NEW.amount_minor; END IF;
  IF NEW.to_bucket = 'Available' THEN d_a := d_a + NEW.amount_minor; END IF;
  IF NEW.to_bucket = 'Reserved' THEN d_r := d_r + NEW.amount_minor; END IF;
  IF NEW.to_bucket = 'Paid' THEN d_p := d_p + NEW.amount_minor; END IF;
  IF NEW.to_bucket = 'Recoverable' THEN d_rc := d_rc + NEW.amount_minor; END IF;
  INSERT INTO partner_balances (tenant_id, partner_id) VALUES (NEW.tenant_id, NEW.partner_id) ON CONFLICT DO NOTHING;
  UPDATE partner_balances SET
    holding_minor = holding_minor + d_h, available_minor = available_minor + d_a, reserved_minor = reserved_minor + d_r,
    paid_minor = paid_minor + d_p, recoverable_minor = recoverable_minor + d_rc,
    gross_earned_minor = gross_earned_minor + CASE WHEN NEW.type = 'Earn' THEN NEW.amount_minor ELSE 0 END,
    reversed_minor = reversed_minor + CASE WHEN NEW.type = 'Reverse' THEN NEW.amount_minor ELSE 0 END,
    recovered_minor = recovered_minor + CASE WHEN NEW.type = 'Recover' THEN NEW.amount_minor ELSE 0 END,
    entry_count = entry_count + 1, version = version + 1, updated_at = NEW.created_at
  WHERE tenant_id = NEW.tenant_id AND partner_id = NEW.partner_id;
  IF NEW.order_line_id IS NOT NULL THEN
    INSERT INTO line_balances (tenant_id, order_line_id, partner_id) VALUES (NEW.tenant_id, NEW.order_line_id, NEW.partner_id) ON CONFLICT DO NOTHING;
    UPDATE line_balances SET
      holding_minor = holding_minor + d_h, available_minor = available_minor + d_a, reserved_minor = reserved_minor + d_r,
      paid_minor = paid_minor + d_p, recoverable_minor = recoverable_minor + d_rc,
      earned_net_minor = earned_net_minor + CASE WHEN NEW.type = 'Earn' THEN NEW.amount_minor WHEN NEW.type IN ('Reverse','Recover') THEN -NEW.amount_minor ELSE 0 END,
      version = version + 1
    WHERE tenant_id = NEW.tenant_id AND order_line_id = NEW.order_line_id AND partner_id = NEW.partner_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commission_entries_apply AFTER INSERT ON commission_entries FOR EACH ROW EXECUTE FUNCTION taki_apply_entry();

-- Kỳ đã chốt không nhận bút toán mới ghi vào kỳ đó (sự kiện muộn ghi kỳ mở + period_of_origin, AC28).
CREATE FUNCTION taki_entry_period_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM periods p WHERE p.tenant_id = NEW.tenant_id AND p.code = NEW.period_code AND p.state = 'finalized') THEN
    PERFORM taki_raise('Kỳ ' || NEW.period_code || ' đã chốt; ghi vào kỳ mở với period_of_origin');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commission_entries_period BEFORE INSERT ON commission_entries FOR EACH ROW EXECUTE FUNCTION taki_entry_period_open();

-- Ngoại lệ hoa hồng: đảo chạm khoản đang giữ cho lệnh chi (AC26), hoàn vượt cơ sở, thiếu phân bổ...
CREATE TABLE commission_exceptions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('reversal_on_reserved','refund_exceeds_basis','pending_allocation','post_payment_recovery','source_conflict')),
  order_line_id text REFERENCES order_lines(id),
  partner_id text REFERENCES partners(id),
  amount_minor bigint,
  source_ref text,
  payout_line_id text,
  state text NOT NULL CHECK (state IN ('open','resolved')),
  note text NOT NULL,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolved_by text,
  UNIQUE (tenant_id, code)
);

-- Nghĩa vụ phải thu hồi sau chi: liên kết khoản hoàn gốc, nguyên tắc trừ và quyết định xử lý (không tự rút tiền, AC25).
CREATE TABLE recoverables (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  partner_id text NOT NULL REFERENCES partners(id),
  order_line_id text REFERENCES order_lines(id),
  refund_ref text,
  entry_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  treatment text NOT NULL DEFAULT 'pending_decision' CHECK (treatment IN ('pending_decision','offset_next_period','collect_by_agreement','waived')),
  state text NOT NULL CHECK (state IN ('open','settled','waived')),
  decided_by text,
  decided_at timestamptz,
  note text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code)
);

-- ===================================================================== Bảng kê, khiếu nại, điều chỉnh
CREATE TABLE statements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  partner_id text NOT NULL REFERENCES partners(id),
  period_code text NOT NULL,
  revision int NOT NULL DEFAULT 1,
  state text NOT NULL CHECK (state IN ('draft','issued','disputed','accepted','finalized','superseded')),
  cut_off timestamptz NOT NULL,
  opening_minor bigint NOT NULL DEFAULT 0,
  earned_minor bigint NOT NULL DEFAULT 0,
  reversed_minor bigint NOT NULL DEFAULT 0,
  released_minor bigint NOT NULL DEFAULT 0,
  reserved_minor bigint NOT NULL DEFAULT 0,
  settled_minor bigint NOT NULL DEFAULT 0,
  holding_minor bigint NOT NULL DEFAULT 0,
  available_minor bigint NOT NULL DEFAULT 0,
  paid_minor bigint NOT NULL DEFAULT 0,
  recoverable_minor bigint NOT NULL DEFAULT 0,
  pending_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  ledger_refs text[] NOT NULL DEFAULT '{}',
  snapshot jsonb NOT NULL,
  content_hash text NOT NULL,
  supersedes_id text,
  prepared_by text NOT NULL,
  issued_at timestamptz,
  response text,
  responded_at timestamptz,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE statement_responses (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  statement_id text NOT NULL REFERENCES statements(id),
  decision text NOT NULL CHECK (decision IN ('accept','dispute')),
  content_hash text NOT NULL,
  evidence_refs text[] NOT NULL DEFAULT '{}',
  actor_id text NOT NULL,
  online boolean NOT NULL DEFAULT true,
  responded_at timestamptz NOT NULL
);

CREATE TABLE disputes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  partner_id text NOT NULL REFERENCES partners(id),
  object_ref text NOT NULL,
  order_line_id text REFERENCES order_lines(id),
  statement_id text REFERENCES statements(id),
  category text NOT NULL CHECK (category IN ('missing_order','attribution','rate','refund','payout')),
  description text NOT NULL,
  evidence_refs text[] NOT NULL DEFAULT '{}',
  state text NOT NULL CHECK (state IN ('open','investigating','resolved','rejected')),
  assignee_member_id text REFERENCES members(id),
  due_at timestamptz,
  hold_minor bigint,
  hold_scope text,
  decision text,
  ledger_impact text,
  created_by text NOT NULL,
  created_via text NOT NULL CHECK (created_via IN ('portal','staff')),
  injection_flags text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Tệp đính kèm khiếu nại/hỗ trợ: chỉ nguồn của chính đối tác (kiểm MIME, kích thước).
CREATE TABLE attachments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  owner_partner_id text REFERENCES partners(id),
  object_type text NOT NULL,
  object_id text NOT NULL,
  file_name text NOT NULL,
  mime text NOT NULL,
  size_bytes int NOT NULL,
  object_key text,
  text_excerpt text,
  injection_flags text[] NOT NULL DEFAULT '{}',
  uploaded_by text NOT NULL,
  uploaded_at timestamptz NOT NULL
);

CREATE TABLE adjustments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  dispute_id text REFERENCES disputes(id),
  partner_id text NOT NULL REFERENCES partners(id),
  order_line_id text REFERENCES order_lines(id),
  amount_minor bigint NOT NULL,
  reason text NOT NULL,
  evidence_refs text[] NOT NULL DEFAULT '{}',
  state text NOT NULL CHECK (state IN ('draft','pending','approved','rejected')),
  content_hash text NOT NULL,
  maker_member_id text NOT NULL REFERENCES members(id),
  checker_member_id text REFERENCES members(id),
  decided_at timestamptz,
  entry_ids text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  CHECK (amount_minor <> 0)
);

-- ===================================================================== Rủi ro
CREATE TABLE risk_cases (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  partner_id text NOT NULL REFERENCES partners(id),
  order_line_ids text[] NOT NULL DEFAULT '{}',
  signals jsonb NOT NULL,
  hold_scope text NOT NULL,
  hold_minor bigint,
  state text NOT NULL CHECK (state IN ('open','investigating','resolved','rejected')),
  owner_member_id text REFERENCES members(id),
  review_due_at timestamptz,
  partner_message text,
  partner_response text,
  decision text,
  decision_reason text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- ===================================================================== Tài khoản nhận tiền và chi trả
-- Số tài khoản mã hoá (account_cipher), UI chỉ hiện đuôi; audit lưu fingerprint (đặc tả mục 10). Quyền đọc riêng.
CREATE TABLE payout_profiles (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  partner_id text NOT NULL REFERENCES partners(id),
  profile_version int NOT NULL,
  state text NOT NULL CHECK (state IN ('pending_verification','verified','rejected','superseded')),
  bank_name text NOT NULL,
  account_holder text NOT NULL,
  account_last4 text NOT NULL,
  account_cipher text NOT NULL,
  fingerprint text NOT NULL,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL,
  step_up_at timestamptz,
  cooldown_until timestamptz,
  verified_by text REFERENCES members(id),
  verified_at timestamptz,
  decision_reason text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, partner_id, profile_version)
);
CREATE UNIQUE INDEX payout_profile_one_verified ON payout_profiles (tenant_id, partner_id) WHERE state = 'verified';

-- Cấu hình chi trả: thuế/khấu trừ, chứng từ, ngưỡng chi. NULL = CHƯA XÁC NHẬN → chặn gửi (AC31). Không hardcode thuế.
CREATE TABLE payout_settings (
  tenant_id text PRIMARY KEY REFERENCES tenants(id),
  tax_configuration jsonb,
  deductions_confirmed boolean NOT NULL DEFAULT false,
  eligibility_confirmed boolean NOT NULL DEFAULT false,
  documents_rule text,
  payout_minimum_minor bigint,
  confirmed_by text,
  confirmed_at timestamptz,
  note text,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE payout_batches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','ready','in_review','approved','sending','closed','exception','rejected','cancelled')),
  period_code text,
  currency text NOT NULL DEFAULT 'VND',
  gross_minor bigint NOT NULL CHECK (gross_minor >= 0),
  deductions_minor bigint,
  fees_minor bigint,
  net_minor bigint,
  content_hash text NOT NULL,
  blocking jsonb NOT NULL DEFAULT '[]'::jsonb,
  maker_member_id text NOT NULL REFERENCES members(id),
  submitted_at timestamptz,
  approver_member_id text REFERENCES members(id),
  approved_hash text,
  approved_at timestamptz,
  approval_invalidated_reason text,
  dispatched_by text,
  dispatched_at timestamptz,
  historical boolean NOT NULL DEFAULT false,
  note text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE payout_lines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  batch_id text NOT NULL REFERENCES payout_batches(id),
  partner_id text NOT NULL REFERENCES partners(id),
  statement_id text REFERENCES statements(id),
  gross_minor bigint NOT NULL CHECK (gross_minor > 0),
  deductions_minor bigint,
  fees_minor bigint,
  net_minor bigint,
  currency text NOT NULL DEFAULT 'VND',
  profile_id text REFERENCES payout_profiles(id),
  profile_version int,
  -- Phân bổ gross xuống từng dòng hàng khả dụng (để reserve/settle theo dòng)
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL CHECK (status IN ('draft','reserved','sent','processing','succeeded','failed','unknown','cancelled')),
  external_ref text,
  source_version int NOT NULL DEFAULT 0,
  attempts int NOT NULL DEFAULT 0,
  last_error text,
  hold_reason text,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, external_ref)
);

-- PaymentAttempt: gross/deductions/fees/net riêng; Paid của sổ là hoa hồng gộp đã tất toán, tiền thực nhận lấy từ net ở đây.
CREATE TABLE payment_attempts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  payout_line_id text REFERENCES payout_lines(id),
  partner_id text NOT NULL REFERENCES partners(id),
  external_ref text NOT NULL,
  request_hash text NOT NULL,
  provider_ref text,
  status text NOT NULL CHECK (status IN ('sent','processing','succeeded','failed','unknown','demo_confirmed')),
  gross_minor bigint NOT NULL,
  deductions_minor bigint,
  fees_minor bigint,
  net_minor bigint,
  currency text NOT NULL DEFAULT 'VND',
  source_version int NOT NULL DEFAULT 0,
  note text,
  created_at timestamptz NOT NULL,
  result_at timestamptz,
  UNIQUE (tenant_id, code)
);

-- Callback trạng thái chi (đã xác thực): append-only để đối chiếu, kể cả callback bị bỏ qua vì cũ (AC37).
CREATE TABLE payout_status_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  payout_line_id text,
  external_ref text,
  status text NOT NULL,
  source_version int NOT NULL,
  outcome text NOT NULL,
  received_at timestamptz NOT NULL
);

-- ===================================================================== Phê duyệt chung (gắn hash + revision)
CREATE TABLE approvals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  content_hash text NOT NULL,
  revision int NOT NULL DEFAULT 1,
  title text NOT NULL,
  summary text,
  maker_member_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','approved','rejected','stale','withdrawn')),
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);
CREATE UNIQUE INDEX approvals_one_pending ON approvals (tenant_id, object_type, object_id) WHERE state = 'pending';

CREATE TABLE approval_decisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  approval_id text NOT NULL REFERENCES approvals(id),
  decision text NOT NULL,
  content_hash text NOT NULL,
  actor_id text NOT NULL,
  reason text NOT NULL,
  decided_at timestamptz NOT NULL
);

-- ===================================================================== AI (chỉ đọc)
CREATE TABLE ai_conversations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  principal_kind text NOT NULL CHECK (principal_kind IN ('staff','partner')),
  principal_id text NOT NULL,
  partner_scope text,
  question text NOT NULL,
  status text NOT NULL CHECK (status IN ('answered','insufficient_data','refused','injection_ignored')),
  answer text NOT NULL,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  missing jsonb NOT NULL DEFAULT '[]'::jsonb,
  flags text[] NOT NULL DEFAULT '{}',
  policy_version text,
  acl_epoch bigint,
  created_at timestamptz NOT NULL
);

SELECT taki_enable_rls();

-- Phiên bản cuối đã xử lý theo aggregate nguồn (đơn App 05): sự kiện đến sớm hơn predecessor phải chờ (AC22).
CREATE TABLE source_aggregates (
  tenant_id text NOT NULL REFERENCES tenants(id),
  aggregate_id text NOT NULL,
  last_version int NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, aggregate_id)
);
SELECT taki_enable_rls();
