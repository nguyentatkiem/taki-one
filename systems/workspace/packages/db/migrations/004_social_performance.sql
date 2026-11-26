-- TAKI WORKSPACE · migration 004 · bảng tin, cộng đồng, thông báo bắt buộc, khảo sát, ghi nhận, mục tiêu, đánh giá

CREATE TABLE communities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  description text,
  topics text[] NOT NULL DEFAULT ARRAY[]::text[],
  icon text,
  color text,
  join_policy text NOT NULL DEFAULT 'open' CHECK (join_policy IN ('open','request','invite')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE community_members (
  tenant_id text NOT NULL REFERENCES tenants(id),
  community_id text NOT NULL REFERENCES communities(id),
  member_id text NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('manager','member')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending')),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (community_id, member_id)
);

-- Bài viết: bắt buộc chọn đối tượng xem; mở rộng phạm vi bài có dữ liệu từ nhóm riêng phải kiểm tra quyền nguồn
CREATE TABLE posts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  author_member_id text NOT NULL,
  kind text NOT NULL DEFAULT 'post' CHECK (kind IN ('post','announcement','event','poll','recognition','question','training')),
  title text,
  body text NOT NULL DEFAULT '',
  audience_type text NOT NULL CHECK (audience_type IN ('company','department','community','members')),
  audience_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  audience_label text NOT NULL,
  community_id text,
  file_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  image_file_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  -- {start_at, end_at, location, mode, registration_open}
  event jsonb,
  poll_id text,
  recognition_id text,
  allow_comments boolean NOT NULL DEFAULT true,
  comments_closed boolean NOT NULL DEFAULT false,
  pinned boolean NOT NULL DEFAULT false,
  pinned_at timestamptz,
  important boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('draft','scheduled','published','hidden')),
  scheduled_at timestamptz,
  published_at timestamptz,
  hidden_reason text,
  hidden_by text,
  source_conversation_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  search_text text NOT NULL DEFAULT ''
);
CREATE INDEX posts_feed_idx ON posts (tenant_id, status, published_at DESC);

CREATE TABLE post_reactions (
  tenant_id text NOT NULL REFERENCES tenants(id),
  post_id text NOT NULL REFERENCES posts(id),
  member_id text NOT NULL,
  emoji text NOT NULL CHECK (emoji IN ('like','love','celebrate','insightful')),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (post_id, member_id)
);

CREATE TABLE post_comments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  post_id text NOT NULL REFERENCES posts(id),
  parent_id text,
  member_id text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL,
  edited_at timestamptz,
  deleted_at timestamptz
);

CREATE TABLE comment_likes (
  tenant_id text NOT NULL REFERENCES tenants(id),
  comment_id text NOT NULL REFERENCES post_comments(id),
  member_id text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (comment_id, member_id)
);

-- Báo cáo nội dung và xử lý kiểm duyệt: có lý do, nhật ký; người viết được thông báo và đề nghị xem xét
CREATE TABLE content_reports (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  object_type text NOT NULL CHECK (object_type IN ('post','comment')),
  object_id text NOT NULL,
  reporter_member_id text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolution text,
  resolved_by text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL
);

CREATE TABLE moderation_actions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  object_type text NOT NULL,
  object_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('pin','unpin','close_comments','open_comments','hide','unhide','appeal','appeal_resolved')),
  reason text,
  actor_member_id text NOT NULL,
  created_at timestamptz NOT NULL
);

-- Thông báo bắt buộc: người nhận chốt khi phát hành, hạn xác nhận, phiên bản; lượt xem và xác nhận đo riêng (AC08)
CREATE TABLE announcements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  issuer_department_id text,
  issuer_member_id text NOT NULL,
  current_version_no int NOT NULL DEFAULT 1,
  audience_type text NOT NULL CHECK (audience_type IN ('company','department','members')),
  audience_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  audience_label text NOT NULL,
  ack_deadline timestamptz,
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('draft','published','closed')),
  post_id text,
  published_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  search_text text NOT NULL DEFAULT ''
);

CREATE TABLE announcement_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  announcement_id text NOT NULL REFERENCES announcements(id),
  version_no int NOT NULL,
  body text NOT NULL,
  changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  file_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  requires_reack boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (announcement_id, version_no)
);

CREATE TABLE announcement_recipients (
  tenant_id text NOT NULL REFERENCES tenants(id),
  announcement_id text NOT NULL REFERENCES announcements(id),
  member_id text NOT NULL,
  PRIMARY KEY (announcement_id, member_id)
);

CREATE TABLE announcement_views (
  tenant_id text NOT NULL REFERENCES tenants(id),
  announcement_id text NOT NULL REFERENCES announcements(id),
  version_no int NOT NULL,
  member_id text NOT NULL,
  first_viewed_at timestamptz NOT NULL,
  PRIMARY KEY (announcement_id, version_no, member_id)
);

CREATE TABLE announcement_acks (
  tenant_id text NOT NULL REFERENCES tenants(id),
  announcement_id text NOT NULL REFERENCES announcements(id),
  version_no int NOT NULL,
  member_id text NOT NULL,
  acked_at timestamptz NOT NULL,
  PRIMARY KEY (announcement_id, version_no, member_id)
);

-- Ghi nhận đồng nghiệp: không tự quy đổi lượt khen thành điểm KPI
CREATE TABLE recognitions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  from_member_id text NOT NULL,
  to_member_id text NOT NULL,
  contribution text NOT NULL,
  culture_value text NOT NULL,
  post_id text,
  created_at timestamptz NOT NULL
);

CREATE TABLE recognition_cheers (
  tenant_id text NOT NULL REFERENCES tenants(id),
  recognition_id text NOT NULL REFERENCES recognitions(id),
  member_id text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (recognition_id, member_id)
);

-- Khảo sát: ghi rõ ẩn danh hay định danh trước khi gửi; ẩn danh lưu voter_hash (chống bỏ phiếu hai lần), không lưu member_id
CREATE TABLE polls (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  question text NOT NULL,
  anonymous boolean NOT NULL DEFAULT false,
  multiple boolean NOT NULL DEFAULT false,
  results_visibility text NOT NULL DEFAULT 'after_vote' CHECK (results_visibility IN ('always','after_vote','owner_only')),
  closes_at timestamptz,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  context_type text NOT NULL CHECK (context_type IN ('post','conversation')),
  context_id text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE poll_options (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  poll_id text NOT NULL REFERENCES polls(id),
  label text NOT NULL,
  position int NOT NULL
);

CREATE TABLE poll_votes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  poll_id text NOT NULL REFERENCES polls(id),
  option_id text NOT NULL REFERENCES poll_options(id),
  member_id text,
  voter_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (poll_id, voter_hash, option_id)
);

-- Hiệu suất: mục tiêu thoả thuận; khoá đầu kỳ, mọi thay đổi trọng số/đích có phiên bản và lý do
CREATE TABLE goal_periods (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  label text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  UNIQUE (tenant_id, code)
);

CREATE TABLE goals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  period_id text NOT NULL REFERENCES goal_periods(id),
  owner_member_id text NOT NULL,
  manager_member_id text,
  title text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','locked','closed','cancelled')),
  overachieve_cap numeric,
  locked_at timestamptz,
  locked_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE kpis (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  goal_id text NOT NULL REFERENCES goals(id),
  title text NOT NULL,
  description text,
  direction text NOT NULL CHECK (direction IN ('higher_better','lower_better','binary','milestone')),
  weight numeric NOT NULL,
  unit text,
  target numeric,
  baseline numeric,
  actual numeric,
  milestones_total int,
  milestones_done int,
  data_source text NOT NULL DEFAULT 'manual' CHECK (data_source IN ('manual','tasks','integration','survey')),
  update_cycle text NOT NULL DEFAULT 'monthly' CHECK (update_cycle IN ('weekly','monthly','quarterly')),
  rule_text text,
  cap numeric,
  zero_target_rule text,
  position int NOT NULL DEFAULT 0,
  evidence_file_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  evidence_links jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by text,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE kpi_updates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kpi_id text NOT NULL REFERENCES kpis(id),
  value numeric,
  milestones_done int,
  note text,
  evidence_file_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','verified','disputed')),
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE goal_changes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  goal_id text NOT NULL REFERENCES goals(id),
  kpi_id text,
  field text NOT NULL CHECK (field IN ('weight','target','direction','added','removed','cap')),
  old_value text,
  new_value text,
  reason text NOT NULL,
  changed_by text NOT NULL,
  version_no int NOT NULL,
  created_at timestamptz NOT NULL
);

-- Phản hồi sai lệch của nhân viên về cách tính, nguồn dữ liệu
CREATE TABLE performance_feedback (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL,
  object_type text NOT NULL CHECK (object_type IN ('kpi','goal','task_stat','review')),
  object_id text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  response text,
  responded_by text,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz
);

-- Năng lực khả dụng (giờ) do quản lý/nhân viên xác nhận theo kỳ: tải công việc chỉ quy ra % khi có số này
CREATE TABLE member_capacity (
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL,
  period_id text NOT NULL REFERENCES goal_periods(id),
  hours numeric NOT NULL,
  confirmed_by text NOT NULL,
  confirmed_at timestamptz NOT NULL,
  PRIMARY KEY (member_id, period_id)
);

-- Vướng mắc của đội nhóm (M26)
CREATE TABLE blockers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  department_id text,
  title text NOT NULL,
  description text,
  related_type text CHECK (related_type IS NULL OR related_type IN ('project','task')),
  related_id text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved')),
  owner_member_id text,
  due_date date,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE review_cycles (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  period_id text REFERENCES goal_periods(id),
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','closed')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL
);

-- Đánh giá: tự đánh giá → quản lý → trao đổi → xác nhận → chốt; yêu cầu xem xét mở phiên bản, giữ bản đã chốt
CREATE TABLE reviews (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  cycle_id text NOT NULL REFERENCES review_cycles(id),
  member_id text NOT NULL,
  manager_member_id text NOT NULL,
  stage text NOT NULL DEFAULT 'self_review' CHECK (stage IN ('self_review','manager_review','discussion','confirmation','closed','appeal')),
  -- {score_pct, summary, strengths[], improvements[], evidence_file_ids[], submitted_at}
  self_assessment jsonb,
  manager_assessment jsonb,
  -- {notes, held_at}
  discussion jsonb,
  development_plan jsonb NOT NULL DEFAULT '[]'::jsonb,
  employee_feedback text,
  employee_confirmed_at timestamptz,
  manager_confirmed_at timestamptz,
  closed_at timestamptz,
  version_no int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (cycle_id, member_id)
);

CREATE TABLE review_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  review_id text NOT NULL REFERENCES reviews(id),
  version_no int NOT NULL,
  snapshot jsonb NOT NULL,
  reason text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL
);
