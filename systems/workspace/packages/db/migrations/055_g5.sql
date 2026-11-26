-- TAKI WORKSPACE · migration 055 · nhóm G5 (bảng tin): đăng ký tham gia sự kiện gắn với bài viết.
-- Bài viết có event (jsonb) nhưng chưa có nơi lưu người đăng ký; bảng mới có tenant_id, RLS bật bằng taki_enable_rls().

CREATE TABLE post_event_registrations (
  tenant_id text NOT NULL REFERENCES tenants(id),
  post_id text NOT NULL REFERENCES posts(id),
  member_id text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (post_id, member_id)
);
CREATE INDEX post_event_registrations_member_idx ON post_event_registrations (tenant_id, member_id);

SELECT taki_enable_rls();
