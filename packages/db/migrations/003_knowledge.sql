-- migration 003 · kho tri thức: không gian, bộ sưu tập, tài liệu, phiên bản, ACL, tiếp nhận, phê duyệt, phát hành, chỉ mục, thu hồi
-- Bốn trục trạng thái ĐỘC LẬP của một phiên bản (đặc tả mục 5): nội dung (content_state), xử lý (processing_state),
-- chỉ mục (index_state), rà soát (tính từ documents.review_due_at). Không gộp thành một nhãn "Hoàn thành".

CREATE TABLE spaces (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  description text,
  org_unit_id text REFERENCES org_units(id),
  default_classification text NOT NULL DEFAULT 'internal' CHECK (default_classification IN ('public','internal','restricted','secret')),
  owner_member_id text REFERENCES members(id),
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

-- Bộ sưu tập chỉ TỔ CHỨC nội dung: thêm tài liệu vào bộ KHÔNG mở rộng quyền xem (AC05).
CREATE TABLE collections (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  space_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  description text,
  audience_label text,
  labels text[] NOT NULL DEFAULT '{}',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, space_id) REFERENCES spaces(tenant_id, id)
);

CREATE TABLE documents (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  title text NOT NULL,
  type text NOT NULL CHECK (type IN ('knowledge','policy','dna','sop','checklist','faq')),
  space_id text NOT NULL,
  owner_member_id text REFERENCES members(id),
  deputy_member_id text REFERENCES members(id),
  org_unit_id text REFERENCES org_units(id),
  applies_to text NOT NULL DEFAULT 'Unknown',
  classification text NOT NULL CHECK (classification IN ('public','internal','restricted','secret')),
  language text NOT NULL DEFAULT 'vi',
  labels text[] NOT NULL DEFAULT '{}',
  origin text NOT NULL DEFAULT 'Unknown',
  review_cycle_days int,
  review_due_at date,
  -- Con trỏ đọc nhanh (nguồn chuẩn là current_pointers); cập nhật cùng transaction đổi con trỏ.
  current_version_id text,
  -- Chặn phục vụ ở cấp tài liệu (mất quyền nguồn, giữ lại pháp lý...) — serving gate đọc cột này.
  serving_blocked_reason text,
  lifecycle text NOT NULL DEFAULT 'active' CHECK (lifecycle IN ('active','archived','soft_deleted','purged')),
  legal_hold boolean NOT NULL DEFAULT false,
  retention_class text NOT NULL DEFAULT 'standard',
  search_text text NOT NULL DEFAULT '',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, space_id) REFERENCES spaces(tenant_id, id)
);
CREATE INDEX documents_space_idx ON documents (tenant_id, space_id);

CREATE TABLE collection_items (
  tenant_id text NOT NULL REFERENCES tenants(id),
  collection_id text NOT NULL REFERENCES collections(id),
  document_id text NOT NULL,
  added_by text NOT NULL,
  added_at timestamptz NOT NULL,
  PRIMARY KEY (collection_id, document_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);

CREATE TABLE document_versions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL,
  version_no int NOT NULL,
  label text NOT NULL,
  -- Bản nháp có revision (ETag); sửa sau khi gửi duyệt tạo revision mới và làm stale lượt duyệt cũ.
  revision int NOT NULL DEFAULT 1,
  content text NOT NULL DEFAULT '',
  content_hash text NOT NULL,
  content_state text NOT NULL CHECK (content_state IN ('draft','in_review','approved','current','superseded','archived','revoked','rejected')),
  processing_state text NOT NULL DEFAULT 'ready' CHECK (processing_state IN ('pending','processing','needs_review','ready','failed','quarantined')),
  index_state text NOT NULL DEFAULT 'none' CHECK (index_state IN ('none','building','ready','failed','deleting')),
  processing_note text,
  author_member_id text REFERENCES members(id),
  change_reason text,
  material_change boolean NOT NULL DEFAULT false,
  restored_from_version_id text,
  source_artifact_id text,
  import_id text,
  submitted_at timestamptz,
  approved_at timestamptz,
  effective_from timestamptz,
  effective_to timestamptz,
  replaced_by_version_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (document_id, version_no),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);
CREATE INDEX versions_doc_idx ON document_versions (tenant_id, document_id, version_no DESC);

-- Bất biến ở DB: nội dung chỉ đổi khi bản là nháp; bản đã duyệt/hiện hành/lưu trữ/thu hồi KHÔNG đổi nội dung hay hash (đặc tả mục 5).
CREATE OR REPLACE FUNCTION taki_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.content IS DISTINCT FROM OLD.content OR NEW.content_hash IS DISTINCT FROM OLD.content_hash) THEN
    IF NOT (NEW.content_state = 'draft' AND OLD.content_state IN ('draft','in_review','rejected')) THEN
      RAISE EXCEPTION 'TAKI_INVARIANT: phiên bản % đã khoá nội dung (trạng thái %); sửa phải tạo phiên bản hoặc revision mới', OLD.label, OLD.content_state;
    END IF;
  END IF;
  IF NEW.version_no <> OLD.version_no OR NEW.document_id <> OLD.document_id THEN
    RAISE EXCEPTION 'TAKI_INVARIANT: không đổi số phiên bản hay tài liệu của một phiên bản';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_versions_immutable BEFORE UPDATE ON document_versions FOR EACH ROW EXECUTE FUNCTION taki_version_immutable();

-- Ảnh chụp bất biến theo hash (bản đã gửi duyệt, bản đã phát hành). So sánh phiên bản dùng đúng hai hash (M11).
CREATE TABLE version_snapshots (
  tenant_id text NOT NULL REFERENCES tenants(id),
  version_id text NOT NULL REFERENCES document_versions(id),
  content_hash text NOT NULL,
  revision int NOT NULL,
  content text NOT NULL,
  reason text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (version_id, content_hash)
);

-- Lịch sử lưu nháp (append-only) và bản bị xung đột (giữ cả hai nháp để đối chiếu, AC12).
CREATE TABLE draft_revisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  version_id text NOT NULL REFERENCES document_versions(id),
  revision int NOT NULL,
  content_hash text NOT NULL,
  saved_by text NOT NULL,
  saved_at timestamptz NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('saved','conflict')),
  base_revision int NOT NULL,
  content text NOT NULL
);
CREATE INDEX draft_revisions_idx ON draft_revisions (tenant_id, version_id, saved_at DESC);

CREATE TABLE document_comments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  version_id text NOT NULL REFERENCES document_versions(id),
  anchor_id text,
  body text NOT NULL,
  author_member_id text NOT NULL REFERENCES members(id),
  resolved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL
);

-- ACL bản ghi: subject (thành viên, đơn vị, vai trò, agent, toàn doanh nghiệp) × tài nguyên (không gian, tài liệu) × hành động.
-- Deny thắng allow. Mức Hạn chế/Mật cần grant trực tiếp trên tài liệu (policy phân loại).
CREATE TABLE acl_grants (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  subject_type text NOT NULL CHECK (subject_type IN ('member','org','role','agent','everyone')),
  subject_id text NOT NULL,
  resource_type text NOT NULL CHECK (resource_type IN ('space','document','collection')),
  resource_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('read','edit','submit','review','publish','revoke','export','manage')),
  effect text NOT NULL CHECK (effect IN ('allow','deny')),
  expires_at timestamptz,
  reason text,
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by text,
  policy_epoch bigint NOT NULL DEFAULT 1
);
CREATE INDEX acl_grants_res_idx ON acl_grants (tenant_id, resource_type, resource_id);
CREATE INDEX acl_grants_subj_idx ON acl_grants (tenant_id, subject_type, subject_id);

CREATE TABLE acl_grant_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  grant_id text NOT NULL,
  event text NOT NULL CHECK (event IN ('granted','revoked','expired')),
  actor_id text NOT NULL,
  reason text,
  epoch bigint NOT NULL,
  occurred_at timestamptz NOT NULL
);

-- Nguồn gốc: bản gốc + bản trích xuất riêng, remote id/revision, ACL nguồn, hash. URL bí mật không vào client/log (uri_ref là tham chiếu).
CREATE TABLE source_artifacts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text,
  kind text NOT NULL CHECK (kind IN ('upload','url','connector','contribution','manual')),
  connector text,
  remote_id text,
  remote_revision text,
  uri_ref text,
  file_name text,
  mime text,
  size_bytes int,
  sha256 text NOT NULL,
  acl_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  original_object_key text,
  extraction_object_key text,
  access_lost_at timestamptz,
  tombstoned_at timestamptz,
  bytes_purged_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL
);

-- Đợt nạp (M05/M06): idempotency key, owner, phân loại, ACL snapshot; từng bước có mã tác vụ + trạng thái.
CREATE TABLE imports (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  name text NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('upload','url','connector','contribution')),
  source_ref text NOT NULL,
  file_name text,
  mime_declared text,
  mime_detected text,
  size_bytes int,
  sha256 text,
  classification text NOT NULL CHECK (classification IN ('public','internal','restricted','secret')),
  owner_member_id text NOT NULL REFERENCES members(id),
  checker_member_id text REFERENCES members(id),
  space_id text,
  target_document_id text,
  acl_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  state text NOT NULL CHECK (state IN ('queued','scanning','quarantined','parsing','review','ready','failed','cancelled','blocked')),
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  reason text,
  artifacts jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_artifact_id text,
  document_id text,
  version_id text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, code)
);

-- Chỗ thiếu khi trích xuất/OCR: giữ trang + toạ độ; KHÔNG tự điền dữ kiện (AC10).
CREATE TABLE extraction_gaps (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  import_id text REFERENCES imports(id),
  version_id text REFERENCES document_versions(id),
  page int,
  bbox jsonb,
  field_label text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved_manual','accepted_missing')),
  resolved_value text,
  resolved_by text,
  resolved_at timestamptz,
  evidence_ref text,
  created_at timestamptz NOT NULL
);

-- Đối chiếu trùng: cùng hash KHÔNG gộp quyền; người phụ trách chọn liên kết hoặc giữ riêng (AC09).
CREATE TABLE duplicate_candidates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  label text NOT NULL,
  import_id text,
  source_artifact_id text,
  candidate_document_id text,
  candidate_version_id text,
  match_kind text NOT NULL CHECK (match_kind IN ('same_hash','near_duplicate','different','no_canonical')),
  similarity numeric(5,4),
  acl_differs boolean NOT NULL DEFAULT false,
  suggestion text NOT NULL CHECK (suggestion IN ('link','keep_separate','verify')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','linked','kept_separate','dismissed')),
  resolution_note text,
  resolved_by text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Phê duyệt gắn version_id + content_hash; stale khi nội dung đổi (AC13); tách tác giả theo policy (AC14).
CREATE TABLE approvals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  object_type text NOT NULL DEFAULT 'document_version' CHECK (object_type IN ('document_version','release','bundle','run_migration','dna_statement','dna_exception','sop_exception','restore_release','acl_change')),
  object_id text NOT NULL,
  version_id text,
  content_hash text NOT NULL,
  revision int NOT NULL DEFAULT 1,
  title text NOT NULL,
  summary text,
  requested_by text NOT NULL REFERENCES members(id),
  author_member_id text,
  reviewers text[] NOT NULL,
  policy_id text,
  policy_version int NOT NULL DEFAULT 1,
  require_separate_author boolean NOT NULL DEFAULT true,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected','changes_requested','stale','withdrawn')),
  due_at timestamptz,
  decided_at timestamptz,
  decided_by text,
  decision_reason text,
  created_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  CHECK (NOT require_separate_author OR decided_by IS NULL OR author_member_id IS NULL OR decided_by <> author_member_id)
);
CREATE INDEX approvals_state_idx ON approvals (tenant_id, state, created_at DESC);

CREATE TABLE approval_decisions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  approval_id text NOT NULL REFERENCES approvals(id),
  decision text NOT NULL CHECK (decision IN ('approve','reject','request_changes','stale','withdrawn','denied')),
  reason text,
  decided_by text NOT NULL,
  on_behalf_of text,
  delegation_id text,
  version_hash text NOT NULL,
  policy_version int NOT NULL,
  outcome text NOT NULL DEFAULT 'applied' CHECK (outcome IN ('applied','rejected_stale','rejected_policy')),
  created_at timestamptz NOT NULL
);

-- Phát hành: effective_from/to, phạm vi, predecessor, người phát hành. Một bản hiện hành theo tài liệu + phạm vi (AC17).
CREATE TABLE releases (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  document_id text NOT NULL,
  version_id text NOT NULL,
  scope_key text NOT NULL DEFAULT 'default',
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  effective_from timestamptz NOT NULL,
  effective_to timestamptz,
  source_timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  predecessor_version_id text,
  state text NOT NULL CHECK (state IN ('scheduled','current','superseded','ended','revoked','cancelled')),
  is_restore boolean NOT NULL DEFAULT false,
  approval_id text,
  released_by text NOT NULL,
  released_at timestamptz NOT NULL,
  activated_at timestamptz,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id),
  FOREIGN KEY (tenant_id, version_id) REFERENCES document_versions(tenant_id, id)
);
CREATE UNIQUE INDEX releases_one_current ON releases (tenant_id, document_id, scope_key) WHERE state = 'current';

-- Con trỏ hiện hành nguyên tử theo tài liệu + phạm vi; revision kiểm tra đồng thời. serving_generation_id = thế hệ chỉ mục đang phục vụ.
CREATE TABLE current_pointers (
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL,
  scope_key text NOT NULL DEFAULT 'default',
  version_id text,
  release_id text,
  serving_generation_id text,
  revision int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, document_id, scope_key),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);

-- Thế hệ chỉ mục: mọi chunk thuộc đúng một version; đổi thế hệ phục vụ nguyên tử, lỗi giữ trạng thái rõ (AC16).
CREATE TABLE index_generations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL,
  version_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('building','ready','serving','retired','failed','purged')),
  chunk_count int NOT NULL DEFAULT 0,
  retriever_version text NOT NULL DEFAULT 'kw-1',
  error text,
  created_at timestamptz NOT NULL,
  ready_at timestamptz,
  serving_at timestamptz,
  retired_at timestamptz,
  FOREIGN KEY (tenant_id, version_id) REFERENCES document_versions(tenant_id, id)
);
CREATE INDEX index_generations_ver_idx ON index_generations (tenant_id, version_id);

-- Chunk = đơn vị tìm kiếm, KHÔNG phải nguồn mới. anchor_id ổn định theo version + section (CitationAnchor).
CREATE TABLE chunks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  generation_id text NOT NULL REFERENCES index_generations(id),
  document_id text NOT NULL,
  version_id text NOT NULL,
  anchor_id text NOT NULL,
  section_path text NOT NULL,
  section_title text,
  page int,
  start_offset int NOT NULL,
  end_offset int NOT NULL,
  text text NOT NULL,
  context_prefix text NOT NULL DEFAULT '',
  text_folded text NOT NULL,
  excerpt_hash text NOT NULL,
  flags text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL
);
CREATE INDEX chunks_gen_idx ON chunks (tenant_id, generation_id);
CREATE INDEX chunks_anchor_idx ON chunks (tenant_id, anchor_id);

-- Neo dẫn nguồn ổn định (không phụ thuộc thế hệ chỉ mục): trỏ đúng version + đoạn; mở nguồn kiểm quyền lại.
CREATE TABLE citation_anchors (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL,
  version_id text NOT NULL,
  section_path text NOT NULL,
  section_title text,
  page int,
  start_offset int NOT NULL,
  end_offset int NOT NULL,
  excerpt_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, version_id) REFERENCES document_versions(tenant_id, id)
);

-- Nhật ký thu hồi (deny registry): serving gate đọc bảng này ở MỌI lần phục vụ; sự kiện cũ phát lại KHÔNG khôi phục (AC18, AC39).
CREATE TABLE revocations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  document_id text NOT NULL,
  version_id text,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text NOT NULL,
  kind text NOT NULL DEFAULT 'content' CHECK (kind IN ('content','source_access_lost','legal','delete_request')),
  epoch bigint NOT NULL,
  revoked_by text NOT NULL,
  revoked_at timestamptz NOT NULL,
  journal_seq bigint NOT NULL,
  UNIQUE (tenant_id, code)
);
CREATE INDEX revocations_doc_idx ON revocations (tenant_id, document_id);

-- Job dọn bất đồng bộ sau thu hồi/xoá: liệt kê từng hạng mục + đối soát phần chưa xong (đặc tả mục 14).
CREATE TABLE cleanup_jobs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('revocation','delete','purge','source_lost')),
  document_id text NOT NULL,
  revocation_id text,
  state text NOT NULL CHECK (state IN ('queued','running','done','partial','blocked_by_hold')),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  reconciliation jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (tenant_id, code)
);

CREATE TABLE legal_holds (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  document_id text NOT NULL,
  reason text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  placed_by text NOT NULL,
  placed_at timestamptz NOT NULL,
  released_by text,
  released_at timestamptz
);

-- Yêu cầu xoá: tách thu hồi phục vụ / soft delete / purge / giữ pháp lý / hết hạn backup (AC38).
CREATE TABLE deletion_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  document_id text NOT NULL,
  reason text NOT NULL,
  serving_state text NOT NULL CHECK (serving_state IN ('serving','hidden')),
  bytes_state text NOT NULL CHECK (bytes_state IN ('kept','held','purge_scheduled','purged')),
  hold_id text,
  backup_expiry_note text,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL,
  cleanup_job_id text,
  UNIQUE (tenant_id, code)
);

-- Sự kiện đọc: mở tài liệu = view (KHÁC xác nhận đã đọc và đạt kiểm tra, AC28).
CREATE TABLE view_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  member_id text NOT NULL,
  document_id text NOT NULL,
  version_id text NOT NULL,
  channel text NOT NULL DEFAULT 'web' CHECK (channel IN ('web','mobile','api')),
  occurred_at timestamptz NOT NULL
);
CREATE INDEX view_events_idx ON view_events (tenant_id, version_id, member_id);

-- Token tải qua gateway: kiểm quyền MỖI lần tải, không chỉ dựa thời hạn link (AC04).
CREATE TABLE download_tokens (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  token_hash text NOT NULL UNIQUE,
  member_id text NOT NULL,
  document_id text NOT NULL,
  version_id text NOT NULL,
  purpose text NOT NULL DEFAULT 'download',
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  last_used_at timestamptz,
  use_count int NOT NULL DEFAULT 0
);

-- Đề nghị chỉnh sửa / báo lỗi (M09, M40): không sửa trực tiếp bản hiện hành; rủi ro nghiêm trọng chuyển owner quyết định thu hồi.
CREATE TABLE change_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  document_id text NOT NULL,
  version_id text NOT NULL,
  anchor_id text,
  section_label text,
  kind text NOT NULL CHECK (kind IN ('error','clarify','outdated','improve','risk')),
  severity text NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  description text NOT NULL,
  evidence text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','triaged','in_progress','resolved','rejected')),
  owner_member_id text,
  requested_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Đồng bộ nguồn từ connector: remote id/revision, ACL nguồn, watermark, tombstone; thay đổi tạo candidate (AC11).
CREATE TABLE connector_sources (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  integration_kind text NOT NULL,
  remote_file_id text NOT NULL,
  remote_revision text NOT NULL,
  remote_title text NOT NULL,
  remote_acl jsonb NOT NULL DEFAULT '[]'::jsonb,
  remote_content text,
  remote_hash text NOT NULL,
  access_state text NOT NULL DEFAULT 'ok' CHECK (access_state IN ('ok','lost','deleted')),
  document_id text,
  last_synced_revision text,
  last_synced_at timestamptz,
  candidate_version_id text,
  last_error text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, integration_kind, remote_file_id)
);

-- Số thứ tự nhật ký thu hồi (toàn hệ thống, tăng đơn điệu) và số mã hiển thị theo tiền tố (UPDATE ... RETURNING giữ khoá dòng).
CREATE SEQUENCE revocation_journal_seq START 100;
CREATE TABLE code_sequences (
  tenant_id text NOT NULL REFERENCES tenants(id),
  prefix text NOT NULL,
  next_value int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, prefix)
);
