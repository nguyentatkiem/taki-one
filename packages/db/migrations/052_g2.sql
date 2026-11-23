-- migration 052 · G2 hợp đồng và ký
-- 1. Hồ sơ xác minh thẩm quyền + kênh liên hệ của người ký THEO TỪNG HỢP ĐỒNG (đặc tả mục 6: trước khi gửi ký phải xác minh
--    người đại diện/uỷ quyền và thông tin liên hệ). Bảng khách hàng/liên hệ thuộc G1 (chỉ đọc), nên xác minh của pháp chế
--    cho từng hợp đồng được lưu riêng ở đây, có người kiểm tra, căn cứ và thời điểm.
-- 2. Nghĩa vụ hợp đồng có phiên bản để sửa đồng thời không ghi đè mù (optimistic concurrency).

CREATE TABLE contract_signer_checks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  contract_id text NOT NULL REFERENCES contracts(id),
  party_role text NOT NULL CHECK (party_role IN ('seller','buyer','witness')),
  contact_id text REFERENCES customer_contacts(id),
  member_id text REFERENCES members(id),
  name text NOT NULL,
  title text,
  authority_ref text NOT NULL,
  channel text NOT NULL,
  channel_verified boolean NOT NULL DEFAULT false,
  note text,
  verified_by text NOT NULL,
  verified_at timestamptz NOT NULL,
  CHECK (contact_id IS NOT NULL OR member_id IS NOT NULL)
);
CREATE INDEX contract_signer_checks_contract ON contract_signer_checks (tenant_id, contract_id);

ALTER TABLE contract_obligations ADD COLUMN version int;
ALTER TABLE contract_obligations ADD COLUMN updated_at timestamptz;
ALTER TABLE contract_obligations ADD COLUMN updated_by text;

SELECT taki_enable_rls();
