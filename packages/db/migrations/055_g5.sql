-- TAKI SEO AGENT OS · migration 055 · bảng bổ sung của nhóm màn G5 (chỉ nhóm G5 sửa file này)
-- Bảng mới phải có tenant_id; khoá ngoại theo cặp (tenant_id, id). Kết thúc bằng taki_enable_rls().
-- G5: S29 đa ngôn ngữ, S30 sản phẩm/template, S31 địa phương, S32 authority, S33 thứ hạng, S34 hiện diện AI.

-- ---------- S29: duyệt bản địa hoá có expected_version + nhật ký kiểm tra hreflang ----------
ALTER TABLE locale_pairs ADD COLUMN version int NOT NULL DEFAULT 1;
ALTER TABLE locale_pairs ADD COLUMN examples_ok boolean;
ALTER TABLE locale_pairs ADD COLUMN review_note text;
ALTER TABLE locale_pairs ADD COLUMN reviewed_at timestamptz;
ALTER TABLE locale_pairs ADD COLUMN group_label text;

CREATE TABLE locale_validations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  pairs_checked int NOT NULL,
  issues jsonb NOT NULL DEFAULT '[]'::jsonb,
  basis text NOT NULL,
  checked_by text NOT NULL,
  checked_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);

-- ---------- S30: thông số sản phẩm, canary theo URL cụ thể, chính sách facet có lý do ----------
ALTER TABLE product_snapshots ADD COLUMN specs jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE product_snapshots ADD COLUMN source_version text;

ALTER TABLE template_versions ADD COLUMN row_version int NOT NULL DEFAULT 1;
ALTER TABLE template_versions ADD COLUMN canary_product_ids text[] NOT NULL DEFAULT ARRAY[]::text[];
ALTER TABLE template_versions ADD COLUMN rollout_proposed_by text;
ALTER TABLE template_versions ADD COLUMN rollout_proposed_at timestamptz;
ALTER TABLE template_versions ADD COLUMN decision_note text;
ALTER TABLE template_versions ADD COLUMN updated_at timestamptz;

CREATE TABLE facet_policies (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  facet text NOT NULL,
  example_values text NOT NULL,
  policy text NOT NULL CHECK (policy IN ('index_follow','noindex_follow','no_url')),
  reason text NOT NULL,
  demand_evidence text,
  inventory_note text,
  decided_by text NOT NULL,
  decided_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, site_id, facet),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);

-- ---------- S31: quan sát NAP theo nguồn, đề xuất cập nhật (không tự gửi), phản hồi review có version ----------
CREATE TABLE nap_observations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  branch_id text NOT NULL,
  source text NOT NULL CHECK (source IN ('website_location_page','local_profile','directory_listing')),
  source_label text NOT NULL,
  name text,
  address text,
  phone text,
  hours text,
  evidence_url text,
  observed_at timestamptz NOT NULL
);

CREATE TABLE local_proposals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  branch_id text NOT NULL,
  field text NOT NULL CHECK (field IN ('name','address','phone','hours','service_area','category')),
  current_value text,
  proposed_value text NOT NULL,
  source_ref text NOT NULL,
  reason text NOT NULL,
  target text NOT NULL CHECK (target IN ('local_profile','website_location_page')),
  status text NOT NULL CHECK (status IN ('proposed','approved','rejected','applied_manually')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

ALTER TABLE review_reply_drafts ADD COLUMN version int NOT NULL DEFAULT 1;
ALTER TABLE review_reply_drafts ADD COLUMN review_source text;
ALTER TABLE review_reply_drafts ADD COLUMN review_date date;
ALTER TABLE review_reply_drafts ADD COLUMN approved_at timestamptz;
ALTER TABLE review_reply_drafts ADD COLUMN sent_by text;
ALTER TABLE review_reply_drafts ADD COLUMN sent_at timestamptz;
ALTER TABLE review_reply_drafts ADD COLUMN sent_note text;
ALTER TABLE review_reply_drafts ADD COLUMN updated_at timestamptz;

-- ---------- S32: version + kết quả recrawl tất định cho demo; PR có quyền liên hệ và bằng chứng ----------
ALTER TABLE backlink_observations ADD COLUMN version int NOT NULL DEFAULT 1;
ALTER TABLE backlink_observations ADD COLUMN demo_recrawl_result text CHECK (demo_recrawl_result IS NULL OR demo_recrawl_result IN ('present','removed','page_404'));
ALTER TABLE backlink_observations ADD COLUMN previous_state text;

ALTER TABLE pr_opportunities ADD COLUMN version int NOT NULL DEFAULT 1;
ALTER TABLE pr_opportunities ADD COLUMN target_domain text;
ALTER TABLE pr_opportunities ADD COLUMN contact_rights text NOT NULL DEFAULT 'unknown' CHECK (contact_rights IN ('public_editorial_contact','existing_relationship','no_permission','unknown'));
ALTER TABLE pr_opportunities ADD COLUMN evidence jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE pr_opportunities ADD COLUMN provider_authority numeric;
ALTER TABLE pr_opportunities ADD COLUMN authority_provider text;
ALTER TABLE pr_opportunities ADD COLUMN sent_note text;
ALTER TABLE pr_opportunities ADD COLUMN updated_at timestamptz;

-- ---------- S34: lớp referral/on-site tách khỏi bộ mẫu và báo cáo nền tảng ----------
CREATE TABLE ai_referral_observations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  referrer text NOT NULL,
  landing_page text,
  sessions int NOT NULL CHECK (sessions >= 0),
  engaged_sessions int NOT NULL DEFAULT 0,
  key_events int NOT NULL DEFAULT 0,
  source_system text NOT NULL,
  definition text NOT NULL,
  data_through date,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);

SELECT taki_enable_rls();
