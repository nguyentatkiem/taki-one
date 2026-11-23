-- TAKI WORKSPACE · migration 002 · tổ chức, danh bạ, chat, tệp, tài liệu, thông báo

CREATE TABLE departments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  parent_id text,
  head_member_id text,
  color text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE branches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  address text,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'
);

-- Hồ sơ thành viên trong doanh nghiệp. Không lưu lương, giấy tờ hay dữ liệu nhạy cảm trong danh bạ.
CREATE TABLE members (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  user_id text,
  employee_code text,
  full_name text NOT NULL,
  -- Tên gọi ngắn hiển thị trong chat (ví dụ "Minh Anh")
  display_name text NOT NULL,
  email text NOT NULL,
  phone_ext text,
  avatar_url text,
  avatar_color text,
  title text,
  department_id text REFERENCES departments(id),
  branch_id text REFERENCES branches(id),
  manager_id text,
  work_location text,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  work_hours text,
  bio text,
  skills text[] NOT NULL DEFAULT ARRAY[]::text[],
  -- Phương thức liên hệ được phép hiển thị: chat, call, email, phone_ext
  contact_methods text[] NOT NULL DEFAULT ARRAY['chat','call','email']::text[],
  kind text NOT NULL DEFAULT 'employee' CHECK (kind IN ('employee','guest')),
  guest_company text,
  guest_expires_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','suspended','offboarded')),
  -- Trạng thái online chỉ thể hiện khả năng liên hệ, không dùng đo hiệu suất
  presence text NOT NULL DEFAULT 'offline' CHECK (presence IN ('online','away','busy','in_meeting','offline','focus')),
  presence_note text,
  presence_updated_at timestamptz,
  joined_at date,
  offboarded_at timestamptz,
  search_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1
);
CREATE INDEX members_dept_idx ON members (tenant_id, department_id);

-- Hội thoại: dm (2 người), group (nhóm làm việc), public_channel, private_channel, meeting (chat trong phòng họp).
CREATE TABLE conversations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('dm','group','public_channel','private_channel','meeting')),
  dm_key text,
  name text,
  description text,
  purpose text,
  conventions text,
  icon text,
  owner_member_id text,
  history_policy text NOT NULL DEFAULT 'since_join' CHECK (history_policy IN ('since_join','full')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  department_id text,
  project_id text,
  meeting_id text,
  -- Quyền trong nhóm theo vai trò thành viên: {add_member:[...], remove_member, edit_info, pin, create_card, announce_all, archive}
  policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  allow_guests boolean NOT NULL DEFAULT false,
  last_seq bigint NOT NULL DEFAULT 0,
  last_message_at timestamptz,
  last_message_preview text,
  last_sender_member_id text,
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, dm_key)
);

CREATE TABLE conversation_members (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  conversation_id text NOT NULL REFERENCES conversations(id),
  member_id text NOT NULL REFERENCES members(id),
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member','guest')),
  joined_at timestamptz NOT NULL,
  left_at timestamptz,
  removed_by text,
  -- Seq đầu tiên được xem (chính sách lịch sử "từ lúc tham gia"); 1 = toàn bộ lịch sử
  history_from_seq bigint NOT NULL DEFAULT 1,
  notify_level text NOT NULL DEFAULT 'all' CHECK (notify_level IN ('all','mentions','none')),
  muted_until timestamptz,
  pinned_at timestamptz,
  marked_unread boolean NOT NULL DEFAULT false,
  last_read_seq bigint NOT NULL DEFAULT 0,
  last_delivered_seq bigint NOT NULL DEFAULT 0,
  last_read_at timestamptz,
  draft_body text,
  draft_updated_at timestamptz,
  UNIQUE (conversation_id, member_id)
);
CREATE INDEX conv_members_member_idx ON conversation_members (tenant_id, member_id);

-- Tin nhắn: seq tăng dần theo hội thoại; client_msg_id chống trùng khi gửi lại (AC01, AC02).
CREATE TABLE messages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  conversation_id text NOT NULL REFERENCES conversations(id),
  seq bigint NOT NULL,
  sender_member_id text,
  kind text NOT NULL DEFAULT 'text' CHECK (kind IN ('text','file','card','system','voice')),
  body text NOT NULL DEFAULT '',
  mentions text[] NOT NULL DEFAULT ARRAY[]::text[],
  mention_all boolean NOT NULL DEFAULT false,
  reply_to_id text,
  thread_root_id text,
  thread_title text,
  thread_reply_count int NOT NULL DEFAULT 0,
  thread_last_reply_at timestamptz,
  thread_resolved_at timestamptz,
  thread_resolved_by text,
  file_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  -- Thẻ tương tác: tham chiếu bản ghi chính (không sao chép trạng thái)
  card_type text CHECK (card_type IS NULL OR card_type IN ('task','meeting','approval','poll','document','announcement','report')),
  card_object_id text,
  card_version int,
  forwarded_from jsonb,
  client_msg_id text,
  edited_at timestamptz,
  recalled_at timestamptz,
  recalled_by text,
  scheduled_message_id text,
  created_at timestamptz NOT NULL,
  search_text text NOT NULL DEFAULT '',
  UNIQUE (conversation_id, seq),
  UNIQUE (conversation_id, sender_member_id, client_msg_id)
);
CREATE INDEX messages_thread_idx ON messages (conversation_id, thread_root_id, seq);
CREATE INDEX messages_card_idx ON messages (tenant_id, card_type, card_object_id);

-- Lịch sử sửa: chỉ quản trị có quyền riêng mới xem (đặc tả mục 5)
CREATE TABLE message_edits (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  message_id text NOT NULL REFERENCES messages(id),
  action text NOT NULL CHECK (action IN ('edit','recall')),
  old_body text,
  actor_member_id text NOT NULL,
  at timestamptz NOT NULL
);

CREATE TABLE message_reactions (
  tenant_id text NOT NULL REFERENCES tenants(id),
  message_id text NOT NULL REFERENCES messages(id),
  member_id text NOT NULL,
  emoji text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (message_id, member_id, emoji)
);

CREATE TABLE thread_follows (
  tenant_id text NOT NULL REFERENCES tenants(id),
  root_message_id text NOT NULL REFERENCES messages(id),
  member_id text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (root_message_id, member_id)
);

-- Lưu cá nhân (tin nhắn, bài viết, tài liệu, công việc)
CREATE TABLE saved_items (
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL,
  object_type text NOT NULL CHECK (object_type IN ('message','post','document','task')),
  object_id text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, member_id, object_type, object_id)
);

-- Ghim trong hội thoại: thông báo, lịch họp, tài liệu, quyết định, tin nhắn
CREATE TABLE pinned_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  conversation_id text NOT NULL REFERENCES conversations(id),
  kind text NOT NULL CHECK (kind IN ('announcement','meeting','document','decision','message')),
  message_id text,
  object_type text,
  object_id text,
  title text NOT NULL,
  detail text,
  pinned_by text NOT NULL,
  pinned_at timestamptz NOT NULL,
  unpinned_at timestamptz
);

-- Hẹn giờ gửi: lưu múi giờ; đến giờ kiểm tra lại tư cách thành viên và quyền; người gửi bị khoá thì dừng (AC15)
CREATE TABLE scheduled_messages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  conversation_id text NOT NULL REFERENCES conversations(id),
  sender_member_id text NOT NULL,
  body text NOT NULL,
  send_at timestamptz NOT NULL,
  timezone text NOT NULL,
  repeat_rule text NOT NULL DEFAULT 'none' CHECK (repeat_rule IN ('none','daily','weekly')),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','sent','cancelled','stopped')),
  stop_reason text,
  sent_message_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1
);

-- Tab ghim trong nhóm: biểu mẫu/liên kết công cụ được quản trị cho phép (không nhận quyền rộng hơn tài khoản)
CREATE TABLE conversation_tabs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  conversation_id text NOT NULL REFERENCES conversations(id),
  kind text NOT NULL CHECK (kind IN ('form','link','tool')),
  title text NOT NULL,
  url text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL
);

-- Tệp: metadata tách khỏi kho byte. Chỉ người khác tải được khi status = ready (đã kiểm tra an toàn).
CREATE TABLE files (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  owner_member_id text NOT NULL,
  name text NOT NULL,
  mime text NOT NULL,
  size_bytes bigint NOT NULL,
  checksum text,
  storage_key text,
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','scanning','ready','blocked','failed','revoked')),
  scan_result text,
  blocked_reason text,
  image_quality text CHECK (image_quality IS NULL OR image_quality IN ('original','optimized')),
  width int,
  height int,
  duration_seconds int,
  preview_kind text NOT NULL DEFAULT 'none' CHECK (preview_kind IN ('image','pdf','audio','video','text','none')),
  -- Nội dung văn bản trích (bản xem trước an toàn, dùng cho tìm kiếm và trợ lý tri thức); không chạy macro/mã nhúng
  preview_text text,
  thumbnail_color text,
  context_type text NOT NULL DEFAULT 'conversation' CHECK (context_type IN ('conversation','post','task','document','meeting','approval','review','goal','announcement','ai','profile')),
  context_id text,
  conversation_id text,
  created_at timestamptz NOT NULL,
  ready_at timestamptz,
  revoked_at timestamptz,
  search_text text NOT NULL DEFAULT '',
  UNIQUE (tenant_id, id)
);
CREATE INDEX files_conv_idx ON files (tenant_id, conversation_id, created_at DESC);

-- Tham chiếu tệp sang nơi khác (chuyển tiếp/chia sẻ giữa nhóm): không cấp quyền tệp gốc nếu người chia sẻ không có quyền chia sẻ
CREATE TABLE file_refs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  file_id text NOT NULL REFERENCES files(id),
  target_type text NOT NULL CHECK (target_type IN ('conversation','post','task','approval','announcement','meeting','review','goal')),
  target_id text NOT NULL,
  shared_by text NOT NULL,
  mode text NOT NULL DEFAULT 'reference' CHECK (mode IN ('reference','copy')),
  created_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX file_refs_target_idx ON file_refs (tenant_id, target_type, target_id);

-- Tải từng phần, tiếp tục sau mất mạng (AC03)
CREATE TABLE upload_sessions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL,
  file_id text NOT NULL REFERENCES files(id),
  name text NOT NULL,
  mime text NOT NULL,
  size_bytes bigint NOT NULL,
  chunk_size int NOT NULL,
  total_chunks int NOT NULL,
  received_chunks int[] NOT NULL DEFAULT ARRAY[]::int[],
  expected_checksum text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','aborted','failed','paused')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

-- URL tải ký ngắn hạn: quyền được kiểm tra lại khi tải (AC04)
CREATE TABLE signed_urls (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  file_id text NOT NULL,
  member_id text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('download','preview')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL
);

-- Tài liệu: chủ sở hữu, phiên bản, quyền đọc/sửa/tải, lịch sử
CREATE TABLE documents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  code text,
  category text NOT NULL DEFAULT 'other' CHECK (category IN ('policy','plan','guide','report','brief','other')),
  owner_member_id text NOT NULL,
  current_version_no int NOT NULL DEFAULT 1,
  current_file_id text,
  project_id text,
  conversation_id text,
  -- restricted: chỉ người/nhóm được cấp; department; company (toàn doanh nghiệp, cần đăng nhập)
  visibility text NOT NULL DEFAULT 'restricted' CHECK (visibility IN ('restricted','department','company')),
  department_id text,
  external_share_enabled boolean NOT NULL DEFAULT false,
  locked_by text,
  locked_at timestamptz,
  effective_from date,
  valid_until date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived','expired')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  search_text text NOT NULL DEFAULT ''
);

CREATE TABLE document_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL REFERENCES documents(id),
  version_no int NOT NULL,
  file_id text,
  note text,
  content_text text,
  page_count int,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (document_id, version_no)
);

CREATE TABLE document_permissions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL REFERENCES documents(id),
  principal_type text NOT NULL CHECK (principal_type IN ('member','department','conversation','project','company')),
  principal_id text,
  can_read boolean NOT NULL DEFAULT true,
  can_edit boolean NOT NULL DEFAULT false,
  can_download boolean NOT NULL DEFAULT true,
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX doc_perm_idx ON document_permissions (tenant_id, document_id);

CREATE TABLE document_comments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL REFERENCES documents(id),
  version_no int NOT NULL,
  member_id text NOT NULL,
  body text NOT NULL,
  page int,
  parent_id text,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz
);

-- Liên kết chia sẻ: mặc định nội bộ + yêu cầu đăng nhập; chia sẻ ra ngoài tắt mặc định, cần quyền + hạn + nhật ký
CREATE TABLE share_links (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL REFERENCES documents(id),
  scope text NOT NULL CHECK (scope IN ('internal','external')),
  audience text,
  token_hash text NOT NULL,
  expires_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  revoked_at timestamptz,
  access_count int NOT NULL DEFAULT 0
);

-- Thông báo: nội dung tối thiểu, không lộ dữ liệu khi mất quyền; chống gửi lặp bằng dedupe_key
CREATE TABLE notifications (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL,
  category text NOT NULL CHECK (category IN ('mention','task','approval','calendar','system','announcement')),
  kind text NOT NULL,
  title text NOT NULL,
  body text,
  link text,
  object_type text,
  object_id text,
  actor_member_id text,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','high','urgent')),
  dedupe_key text,
  read_at timestamptz,
  snoozed_until timestamptz,
  acted_at timestamptz,
  suppressed_reason text,
  channels text[] NOT NULL DEFAULT ARRAY['in_app']::text[],
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, member_id, dedupe_key)
);
CREATE INDEX notifications_member_idx ON notifications (tenant_id, member_id, created_at DESC);

CREATE TABLE notification_prefs (
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL,
  -- {mention:{in_app,push,email}, task:{...}, approval:{...}, calendar:{...}, system:{...}}
  channels jsonb NOT NULL DEFAULT '{}'::jsonb,
  quiet_enabled boolean NOT NULL DEFAULT false,
  quiet_start text,
  quiet_end text,
  focus_until timestamptz,
  hide_on_lockscreen boolean NOT NULL DEFAULT true,
  enter_to_send boolean NOT NULL DEFAULT true,
  language text NOT NULL DEFAULT 'vi',
  appearance text NOT NULL DEFAULT 'light' CHECK (appearance IN ('light','dark','system')),
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, member_id)
);
