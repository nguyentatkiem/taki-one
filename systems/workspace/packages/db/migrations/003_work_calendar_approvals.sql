-- TAKI WORKSPACE · migration 003 · dự án, công việc, lịch, cuộc họp, phê duyệt

CREATE TABLE projects (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  description text,
  department_id text,
  owner_member_id text NOT NULL,
  start_date date,
  end_date date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','archived')),
  -- Việc đơn giản không yêu cầu nghiệm thu được hoàn tất trực tiếp khi dự án cho phép
  allow_direct_complete boolean NOT NULL DEFAULT true,
  visibility text NOT NULL DEFAULT 'members' CHECK (visibility IN ('members','department','company')),
  task_prefix text NOT NULL DEFAULT 'CV',
  task_seq int NOT NULL DEFAULT 0,
  color text,
  conversation_id text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE project_members (
  tenant_id text NOT NULL REFERENCES tenants(id),
  project_id text NOT NULL REFERENCES projects(id),
  member_id text NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('manager','member','viewer')),
  starred boolean NOT NULL DEFAULT false,
  added_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, member_id)
);

-- Bản ghi chính của việc: thẻ chat, Kanban và lịch cùng đọc bản ghi này (không tạo bản sao)
CREATE TABLE tasks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  project_id text REFERENCES projects(id),
  parent_id text,
  title text NOT NULL,
  description text,
  assignee_member_id text,
  collaborator_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  reviewer_member_id text,
  created_by text NOT NULL,
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','assigned','declined','accepted','in_progress','blocked','review','done','cancelled')),
  requires_review boolean NOT NULL DEFAULT true,
  original_due_at timestamptz,
  due_at timestamptz,
  start_at timestamptz,
  estimate_hours numeric,
  depends_on text[] NOT NULL DEFAULT ARRAY[]::text[],
  -- [{id, text, met}]
  acceptance_criteria jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- [{id, text, done}]
  checklist jsonb NOT NULL DEFAULT '[]'::jsonb,
  tags text[] NOT NULL DEFAULT ARRAY[]::text[],
  progress int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  blocked_reason text,
  blocked_helper_member_id text,
  blocked_eta date,
  decline_reason text,
  source_message_id text,
  source_conversation_id text,
  kanban_rank numeric NOT NULL DEFAULT 0,
  accepted_at timestamptz,
  started_at timestamptz,
  review_submitted_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  reopened_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  search_text text NOT NULL DEFAULT '',
  UNIQUE (tenant_id, code)
);
CREATE INDEX tasks_assignee_idx ON tasks (tenant_id, assignee_member_id, status);
CREATE INDEX tasks_project_idx ON tasks (tenant_id, project_id, status);
-- Tạo việc từ chat: một tin nguồn chỉ sinh một việc qua cùng khoá chống lặp (AC05)
CREATE TABLE task_source_keys (
  tenant_id text NOT NULL REFERENCES tenants(id),
  source_message_id text NOT NULL,
  idempotency_key text NOT NULL,
  task_id text NOT NULL,
  PRIMARY KEY (tenant_id, source_message_id, idempotency_key)
);

CREATE TABLE task_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  task_id text NOT NULL REFERENCES tasks(id),
  actor_member_id text,
  action text NOT NULL,
  from_status text,
  to_status text,
  reason text,
  data jsonb,
  created_at timestamptz NOT NULL
);
CREATE INDEX task_events_idx ON task_events (task_id, created_at);

-- Đổi hạn: giữ hạn gốc, người đổi, lý do (AC06)
CREATE TABLE task_due_changes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  task_id text NOT NULL REFERENCES tasks(id),
  old_due_at timestamptz,
  new_due_at timestamptz NOT NULL,
  reason text NOT NULL,
  changed_by text NOT NULL,
  changed_at timestamptz NOT NULL
);

CREATE TABLE task_evidence (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  task_id text NOT NULL REFERENCES tasks(id),
  kind text NOT NULL CHECK (kind IN ('file','link','note')),
  file_id text,
  url text,
  note text,
  added_by text NOT NULL,
  created_at timestamptz NOT NULL,
  removed_at timestamptz
);

CREATE TABLE task_comments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  task_id text NOT NULL REFERENCES tasks(id),
  member_id text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL
);

-- Cuộc họp: ghi âm/ghi hình tắt mặc định; hủy họp thu hồi liên kết tham gia
CREATE TABLE meetings (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  organizer_member_id text NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  timezone text NOT NULL,
  agenda jsonb NOT NULL DEFAULT '[]'::jsonb,
  location text,
  online boolean NOT NULL DEFAULT true,
  recurrence text NOT NULL DEFAULT 'none' CHECK (recurrence IN ('none','daily','weekly','monthly')),
  lobby_enabled boolean NOT NULL DEFAULT true,
  source_conversation_id text,
  room_conversation_id text,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','live','ended','cancelled')),
  join_token text,
  join_revoked_at timestamptz,
  recording_enabled boolean NOT NULL DEFAULT false,
  recording_started_at timestamptz,
  recording_stopped_at timestamptz,
  recording_by text,
  document_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  file_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  cancelled_reason text,
  started_at timestamptz,
  ended_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);
CREATE INDEX meetings_time_idx ON meetings (tenant_id, start_at);

CREATE TABLE meeting_attendees (
  tenant_id text NOT NULL REFERENCES tenants(id),
  meeting_id text NOT NULL REFERENCES meetings(id),
  member_id text NOT NULL,
  response text NOT NULL DEFAULT 'pending' CHECK (response IN ('pending','accepted','tentative','declined')),
  required boolean NOT NULL DEFAULT true,
  responded_at timestamptz,
  lobby_at timestamptz,
  admitted_at timestamptz,
  joined_at timestamptz,
  left_at timestamptz,
  mic_on boolean NOT NULL DEFAULT false,
  cam_on boolean NOT NULL DEFAULT false,
  audio_only boolean NOT NULL DEFAULT false,
  hand_raised_at timestamptz,
  presenting boolean NOT NULL DEFAULT false,
  can_present boolean NOT NULL DEFAULT false,
  recording_notified_at timestamptz,
  PRIMARY KEY (meeting_id, member_id)
);

-- Sự kiện cá nhân trên lịch; lịch riêng tư chỉ hiển thị rảnh/bận cho người khác, không lộ tên
CREATE TABLE calendar_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  owner_member_id text NOT NULL,
  title text NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  timezone text NOT NULL,
  is_private boolean NOT NULL DEFAULT false,
  kind text NOT NULL DEFAULT 'personal' CHECK (kind IN ('personal','focus','leave','external','company')),
  location text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE recording_consents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  meeting_id text NOT NULL REFERENCES meetings(id),
  member_id text NOT NULL,
  event text NOT NULL CHECK (event IN ('notified','consented','declined','left')),
  at timestamptz NOT NULL
);

CREATE TABLE meeting_recordings (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  meeting_id text NOT NULL REFERENCES meetings(id),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  duration_seconds int,
  access text NOT NULL DEFAULT 'attendees' CHECK (access IN ('attendees','organizer')),
  retention_until date,
  has_transcript boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL
);

-- Transcript: người nói chưa xác định để null (AI ghi "Cần xác nhận", không suy đoán)
CREATE TABLE transcript_segments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  meeting_id text NOT NULL REFERENCES meetings(id),
  seq int NOT NULL,
  speaker_member_id text,
  speaker_label text,
  start_ms int NOT NULL,
  end_ms int NOT NULL,
  text text NOT NULL,
  UNIQUE (meeting_id, seq)
);

CREATE TABLE meeting_minutes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  meeting_id text NOT NULL REFERENCES meetings(id) UNIQUE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','published')),
  -- [{text, refs:[{start_ms,end_ms}]}]
  issues jsonb NOT NULL DEFAULT '[]'::jsonb,
  decisions jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- [{id, title, assignee_member_id|null, due_at|null, needs_confirmation:[...], refs, task_id|null, accepted:boolean}]
  action_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text,
  generated_by text,
  generated_at timestamptz,
  edited_by text,
  edited_at timestamptz,
  approved_by text,
  approved_at timestamptz,
  published_at timestamptz,
  version int NOT NULL DEFAULT 1
);

-- Phê duyệt: hồ sơ có phiên bản; chỉ quyết định hợp lệ đầu tiên được chấp nhận (AC12)
CREATE TABLE approval_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('plan','purchase','event','training','budget','content','leave','other')),
  title text NOT NULL,
  description text,
  requester_member_id text NOT NULL,
  department_id text,
  current_version_no int NOT NULL DEFAULT 1,
  approver_member_ids text[] NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','changes_requested','approved','rejected','withdrawn','superseded')),
  reason_required_for text[] NOT NULL DEFAULT ARRAY['changes_requested','rejected']::text[],
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  due_at timestamptz,
  source_conversation_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  search_text text NOT NULL DEFAULT '',
  UNIQUE (tenant_id, code)
);

CREATE TABLE approval_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  request_id text NOT NULL REFERENCES approval_requests(id),
  version_no int NOT NULL,
  label text NOT NULL,
  description text,
  file_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  change_note text,
  content_hash text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (request_id, version_no)
);

CREATE TABLE approval_decisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  request_id text NOT NULL REFERENCES approval_requests(id),
  version_no int NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved','changes_requested','rejected')),
  reason text,
  decided_by text NOT NULL,
  decided_at timestamptz NOT NULL,
  UNIQUE (request_id, version_no)
);
