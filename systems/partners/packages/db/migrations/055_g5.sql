-- migration 055 · nhóm G5 (khiếu nại, chi trả, rủi ro): cột bổ sung NULLABLE, không đổi cột cũ.
-- disputes: vết phân công và quyết định của người xử lý độc lập, liên kết điều chỉnh chờ duyệt (không sửa tiền trực tiếp).
ALTER TABLE disputes ADD COLUMN IF NOT EXISTS assigned_by text;
ALTER TABLE disputes ADD COLUMN IF NOT EXISTS assigned_at timestamptz;
ALTER TABLE disputes ADD COLUMN IF NOT EXISTS decision_reason text;
ALTER TABLE disputes ADD COLUMN IF NOT EXISTS decided_by text;
ALTER TABLE disputes ADD COLUMN IF NOT EXISTS decided_at timestamptz;
ALTER TABLE disputes ADD COLUMN IF NOT EXISTS adjustment_id text;

-- risk_cases: phản hồi của đối tác là dữ liệu không đáng tin (cờ chống chèn lệnh), bằng chứng của người kết luận.
ALTER TABLE risk_cases ADD COLUMN IF NOT EXISTS partner_response_flags text[];
ALTER TABLE risk_cases ADD COLUMN IF NOT EXISTS partner_responded_at timestamptz;
ALTER TABLE risk_cases ADD COLUMN IF NOT EXISTS evidence_refs text[];

SELECT taki_enable_rls();
