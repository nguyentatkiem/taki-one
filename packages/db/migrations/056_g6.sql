-- migration 056 · nhóm G6 (tổng quan, phê duyệt, báo cáo, AI, quản trị, kết nối)
-- Chỉ thêm bảng mới (có tenant_id, RLS) và cột nullable. Không sửa bảng/cột của nhóm khác.

-- Snapshot thanh toán gửi CRM (đặc tả mục 15: "CRM nhận snapshot có version, không cộng delta lặp").
-- aggregate_version = số thứ tự sổ của đơn (đơn + bút toán + điều chỉnh + hoàn thành công), chỉ tăng; consumer chỉ ghi khi mới hơn.
CREATE TABLE crm_payment_snapshots (
  order_id text PRIMARY KEY REFERENCES orders(id),
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL,
  aggregate_version int NOT NULL,
  snapshot jsonb NOT NULL,
  as_of date NOT NULL,
  source_event_id text,
  source_event_type text,
  -- Kết nối CRM chưa có: snapshot giữ ở app, trạng thái gửi "not_connected" (không giả đã gửi)
  push_status text NOT NULL DEFAULT 'not_connected' CHECK (push_status IN ('not_connected','pending','sent','failed')),
  pushed_at timestamptz,
  updated_at timestamptz NOT NULL
);
CREATE INDEX crm_payment_snapshots_tenant ON crm_payment_snapshots (tenant_id, updated_at DESC);

-- Đề xuất bộ quy tắc phê duyệt mới (M31 "Lưu bản cấu hình"): gửi duyệt "policy_change" (giám đốc, MFA).
-- Duyệt xong mới kích hoạt policy_set_version mới; bộ cũ chuyển superseded. Đề xuất có version + hash nội dung.
CREATE TABLE policy_change_proposals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  code text NOT NULL,
  base_set_version int NOT NULL,
  target_set_version int NOT NULL,
  policies jsonb NOT NULL,
  effective_from date NOT NULL,
  reason text NOT NULL,
  content_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending_approval','changes_requested','approved','rejected','withdrawn','superseded')),
  approval_id text,
  requested_by text NOT NULL,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Xuất dữ liệu: nội dung CSV giữ ở bản ghi (demo; production đưa vào object storage có mã hoá), dấu phạm vi quyền lúc tạo
-- để lúc tải kiểm tra lại (AC35: đổi/thu hồi quyền giữa chừng → từ chối).
ALTER TABLE exports ADD COLUMN IF NOT EXISTS content text;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS content_sha256 text;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS scope_signature text;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS job_id text;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS file_name text;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS legal_entity_ids text[];

-- Quyết định của người dùng với kết quả AI (giữ làm ghi chú / bỏ qua) + ghi chú.
ALTER TABLE ai_runs ADD COLUMN IF NOT EXISTS decision_note text;
ALTER TABLE ai_runs ADD COLUMN IF NOT EXISTS decided_at timestamptz;

SELECT taki_enable_rls();
