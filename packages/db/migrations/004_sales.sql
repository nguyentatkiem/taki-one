-- TAKI CRM & SALES OS · migration 004 · pipeline, cơ hội, hoạt động, hộp thư, chuỗi chăm sóc, nguồn marketing (đặc tả mục 9, 10, 13)

-- Pipeline B2C/B2B do admin kinh doanh cấu hình; mỗi lần lưu tạo phiên bản cấu hình (snapshot dự báo cũ giữ xác suất của nó).
CREATE TABLE pipelines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('b2c','b2b','renewal')),
  require_next_action boolean NOT NULL DEFAULT true,
  config_version int NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE pipeline_stages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  pipeline_id text NOT NULL REFERENCES pipelines(id),
  key text NOT NULL,
  name text NOT NULL,
  position int NOT NULL,
  -- Xác suất quy ước (%) dùng cho pipeline có trọng số; KHÔNG phải dự đoán AI
  probability numeric(5,2) NOT NULL DEFAULT 0,
  -- Tiêu chí vào giai đoạn (key trong @taki/domain STAGE_CRITERIA)
  entry_criteria text[] NOT NULL DEFAULT '{}',
  exit_note text,
  is_won boolean NOT NULL DEFAULT false,
  is_lost boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  retired_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (pipeline_id, key)
);

CREATE TABLE pipeline_config_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  pipeline_id text NOT NULL REFERENCES pipelines(id),
  config_version int NOT NULL,
  snapshot jsonb NOT NULL,
  note text,
  migration_plan jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (pipeline_id, config_version)
);

-- Lý do mất cấu hình tập trung.
CREATE TABLE loss_reasons (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  label text NOT NULL,
  requires_competitor boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  position int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, code)
);

-- Cơ hội: amount = giá trị kỳ vọng trước thuế; agreed_amount sau khi thắng. Một tiền tệ mỗi cơ hội (không trộn khi chưa có tỷ giá).
CREATE TABLE opportunities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  customer_id text NOT NULL REFERENCES customers(id),
  contact_id text REFERENCES contacts(id),
  account_id text REFERENCES accounts(id),
  pipeline_id text NOT NULL REFERENCES pipelines(id),
  stage_id text NOT NULL REFERENCES pipeline_stages(id),
  owner_id text NOT NULL REFERENCES members(id),
  team_id text REFERENCES teams(id),
  product_interest text,
  need text,
  amount numeric(18,2),
  currency text NOT NULL DEFAULT 'VND',
  expected_close_date date,
  next_action text,
  next_action_due_at timestamptz,
  decision_maker_contact_id text REFERENCES contacts(id),
  decision_maker_state text CHECK (decision_maker_state IN ('known','unknown_declared')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost')),
  agreed_amount numeric(18,2),
  closed_at timestamptz,
  close_reason_code text,
  close_note text,
  competitor text,
  won_evidence jsonb,
  stage_entered_at timestamptz NOT NULL,
  last_activity_at timestamptz,
  last_customer_reply_at timestamptz,
  source_lead_id text,
  original_opportunity_id text REFERENCES opportunities(id),
  renewal_reason text,
  is_test boolean NOT NULL DEFAULT false,
  search_text text NOT NULL DEFAULT '',
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);
CREATE INDEX opportunities_owner_idx ON opportunities (tenant_id, owner_id, status);
CREATE INDEX opportunities_customer_idx ON opportunities (tenant_id, customer_id);

-- Lịch sử chuyển giai đoạn (append-only).
CREATE TABLE opportunity_stage_history (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  opportunity_id text NOT NULL REFERENCES opportunities(id),
  from_stage_id text,
  to_stage_id text NOT NULL,
  amount numeric(18,2),
  probability numeric(5,2),
  changed_by text NOT NULL,
  changed_at timestamptz NOT NULL,
  note text
);
CREATE INDEX opp_stage_history_idx ON opportunity_stage_history (tenant_id, opportunity_id, changed_at);

-- Sự kiện đóng/mở lại (append-only): mở lại không xoá lần đóng cũ; báo cáo theo lần đóng hợp lệ cuối (valid = chưa bị mở lại).
CREATE TABLE opportunity_closures (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  opportunity_id text NOT NULL REFERENCES opportunities(id),
  outcome text NOT NULL CHECK (outcome IN ('won','lost','reopened')),
  amount numeric(18,2),
  currency text NOT NULL DEFAULT 'VND',
  reason_code text,
  note text,
  competitor text,
  evidence jsonb,
  opportunity_version int NOT NULL,
  closed_by text NOT NULL,
  closed_at timestamptz NOT NULL
);
CREATE INDEX opp_closures_idx ON opportunity_closures (tenant_id, opportunity_id, closed_at);

-- Hoạt động: cuộc gọi, cuộc hẹn, email, tin nhắn, nhiệm vụ, ghi chú. Lưu UTC + timezone IANA. Hoàn thành phải có kết quả phù hợp loại.
-- Lịch hẹn dùng event_id ổn định (đổi/huỷ cập nhật cùng event_id, không tạo lịch trùng); workspace_event_id khi Workspace khả dụng.
CREATE TABLE activities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('call','meeting','email','message','task','note')),
  subject text NOT NULL,
  body text,
  customer_id text REFERENCES customers(id),
  contact_id text REFERENCES contacts(id),
  opportunity_id text REFERENCES opportunities(id),
  lead_id text REFERENCES leads(id),
  owner_id text NOT NULL REFERENCES members(id),
  participant_ids text[] NOT NULL DEFAULT '{}',
  external_attendees jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','done','cancelled')),
  due_at timestamptz,
  start_at timestamptz,
  end_at timestamptz,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  location text,
  reminder_minutes int,
  done_at timestamptz,
  outcome text,
  outcome_note text,
  next_step text,
  next_step_due_at timestamptz,
  event_id text,
  workspace_event_id text,
  workspace_sync_state text CHECK (workspace_sync_state IN ('not_connected','pending','synced','failed')),
  cancel_reason text,
  -- Ghi âm/transcript chỉ khi nguồn, quyền và thông báo đã cấu hình
  recording_allowed boolean NOT NULL DEFAULT false,
  recording_ref text,
  transcript jsonb,
  ai_summary_draft jsonb,
  ai_summary_confirmed_at timestamptz,
  ai_summary_confirmed_by text,
  is_private boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT 'manual',
  source_ref text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);
CREATE INDEX activities_owner_idx ON activities (tenant_id, owner_id, status, due_at);
CREATE INDEX activities_customer_idx ON activities (tenant_id, customer_id);
CREATE INDEX activities_opp_idx ON activities (tenant_id, opportunity_id);
CREATE UNIQUE INDEX activities_event_uq ON activities (tenant_id, event_id) WHERE event_id IS NOT NULL;

-- Hộp thư khách hàng qua connector được phê duyệt.
CREATE TABLE inbox_threads (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  channel text NOT NULL CHECK (channel IN ('email','zalo','sms','messenger')),
  connector_id text,
  external_thread_id text,
  customer_id text REFERENCES customers(id),
  contact_id text REFERENCES contacts(id),
  lead_id text REFERENCES leads(id),
  owner_id text REFERENCES members(id),
  subject text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','closed')),
  last_message_at timestamptz,
  last_inbound_at timestamptz,
  unread_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);
CREATE INDEX inbox_threads_owner_idx ON inbox_threads (tenant_id, owner_id, last_message_at DESC);

-- Tin nhắn: Nháp → Đang gửi → Đã gửi đến nhà cung cấp → Đã phát/Đã đọc (chỉ khi nhà cung cấp xác nhận) | Lỗi.
-- client_msg_id chống trùng khi gửi lại; nội dung khách là dữ liệu không tin cậy (injection_flags).
CREATE TABLE inbox_messages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  thread_id text NOT NULL REFERENCES inbox_threads(id),
  direction text NOT NULL CHECK (direction IN ('in','out')),
  body text NOT NULL,
  author_member_id text,
  client_msg_id text,
  status text NOT NULL CHECK (status IN ('draft','sending','sent','delivered','read','failed','received')),
  provider_message_id text,
  provider_status_at timestamptz,
  error_code text,
  error_detail text,
  attempts int NOT NULL DEFAULT 0,
  template_id text,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  injection_flags text[] NOT NULL DEFAULT '{}',
  purpose text NOT NULL DEFAULT 'care' CHECK (purpose IN ('marketing','transactional','care')),
  sequence_run_id text,
  created_at timestamptz NOT NULL,
  sent_at timestamptz,
  version int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX inbox_messages_client_uq ON inbox_messages (thread_id, client_msg_id) WHERE client_msg_id IS NOT NULL;
CREATE INDEX inbox_messages_thread_idx ON inbox_messages (tenant_id, thread_id, created_at);

CREATE TABLE message_templates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  channel text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('marketing','transactional','care')),
  body text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  approved_by text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Chuỗi chăm sóc: bước, khoảng chờ, điều kiện tiếp tục/dừng, quota, người duyệt. Trước mỗi bước kiểm tra quyền liên hệ, phản hồi, cơ hội đóng.
CREATE TABLE care_sequences (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  segment_id text REFERENCES customer_segments(id),
  purpose text NOT NULL DEFAULT 'care' CHECK (purpose IN ('marketing','transactional','care')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','active','paused','stopped')),
  -- [{ step_no, channel, wait_hours, template_id, action: "send"|"task" }]
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- { on_reply: true, on_opt_out: true, on_owner_change: true, on_opportunity_closed: true }
  stop_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  daily_quota int NOT NULL DEFAULT 50,
  owner_id text NOT NULL REFERENCES members(id),
  approver_id text,
  submitted_at timestamptz,
  approved_at timestamptz,
  stopped_reason text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE sequence_enrollments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  sequence_id text NOT NULL REFERENCES care_sequences(id),
  customer_id text NOT NULL REFERENCES customers(id),
  contact_id text REFERENCES contacts(id),
  opportunity_id text REFERENCES opportunities(id),
  owner_id_at_enroll text,
  current_step int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','stopped')),
  next_run_at timestamptz,
  stop_reason text,
  stopped_at timestamptz,
  enrolled_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (sequence_id, customer_id)
);

-- Mỗi bước của một khách chạy tối đa một lần (retry không lặp tác dụng).
CREATE TABLE sequence_step_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  enrollment_id text NOT NULL REFERENCES sequence_enrollments(id),
  step_no int NOT NULL,
  status text NOT NULL CHECK (status IN ('sent','skipped','blocked','manual_task','failed')),
  reason text,
  message_id text,
  activity_id text,
  ran_at timestamptz NOT NULL,
  UNIQUE (enrollment_id, step_no)
);

-- Nguồn marketing: chiến dịch (Ads/Content/SEO là nguồn chuẩn), touchpoint gắn lead/khách, chi phí đồng bộ.
CREATE TABLE campaigns (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  channel text NOT NULL,
  source_system text NOT NULL,
  external_campaign_id text,
  utm_campaign text,
  started_on date,
  ended_on date,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, code)
);

CREATE TABLE touchpoints (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  lead_id text REFERENCES leads(id),
  customer_id text REFERENCES customers(id),
  campaign_id text REFERENCES campaigns(id),
  kind text NOT NULL,
  utm jsonb NOT NULL DEFAULT '{}'::jsonb,
  utm_norm jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL,
  source_system text NOT NULL
);
CREATE INDEX touchpoints_lead_idx ON touchpoints (tenant_id, lead_id, occurred_at);

-- Chi phí marketing đồng bộ (CPL/CAC). Thiếu chi phí = không có dòng → "Chưa đủ dữ liệu", không coi là 0.
CREATE TABLE marketing_costs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  campaign_id text REFERENCES campaigns(id),
  period text NOT NULL,
  amount numeric(18,2) NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  source_system text NOT NULL,
  synced_at timestamptz NOT NULL,
  UNIQUE (tenant_id, campaign_id, period)
);

-- Thay đổi attribution phải có lý do + lịch sử (không sửa nguồn chỉ để đổi người được ghi nhận).
CREATE TABLE attribution_changes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  lead_id text NOT NULL REFERENCES leads(id),
  field text NOT NULL,
  before_value jsonb,
  after_value jsonb,
  reason text NOT NULL,
  changed_by text NOT NULL,
  changed_at timestamptz NOT NULL
);
