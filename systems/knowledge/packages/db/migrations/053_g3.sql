-- migration 053 · nhóm G3 (DNA doanh nghiệp): chỉ thêm cột nullable và bảng mới (DEV_GUIDE mục Schema).
-- 1) Tuyên bố DNA gắn câu hỏi của trụ cột: độ đầy đủ = số câu hỏi đã có tuyên bố hiện hành / tổng câu hỏi trụ cột (có tử/mẫu số).
-- 2) Câu trả lời phỏng vấn giữ neo nguồn (đoạn §) để mở qua cổng kiểm quyền GET /source/:anchor_id.
-- 3) Ghi đè DNA: lý do đề xuất và lý do quyết định của chủ sở hữu DNA (đề xuất ngoại lệ, AC21).
-- 4) Mâu thuẫn nguồn: căn cứ giải quyết CHỈ là phạm vi, thẩm quyền, thời gian hiệu lực hoặc quyết định của chủ sở hữu;
--    KHÔNG có lựa chọn "mới hơn" (AC22). Ràng buộc ở DB là chốt chặn cuối.
-- 5) Đề nghị cập nhật tuyên bố DNA (M16): không sửa tuyên bố trực tiếp; chủ sở hữu rà soát phần phụ thuộc rồi quyết định.

ALTER TABLE dna_statements ADD COLUMN question_id text REFERENCES dna_questions(id);
CREATE INDEX dna_statements_question_idx ON dna_statements (tenant_id, question_id);
CREATE INDEX dna_statements_field_idx ON dna_statements (tenant_id, field_key, layer_id);

ALTER TABLE dna_answers ADD COLUMN source_anchor_id text;

ALTER TABLE dna_overrides ADD COLUMN proposal_reason text;
ALTER TABLE dna_overrides ADD COLUMN decision_reason text;

ALTER TABLE knowledge_conflicts ADD COLUMN resolution_basis text CHECK (resolution_basis IS NULL OR resolution_basis IN ('scope','authority','effective_period','owner_decision'));
ALTER TABLE knowledge_conflicts ADD COLUMN kept_refs jsonb;

CREATE TABLE dna_change_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  statement_id text NOT NULL REFERENCES dna_statements(id),
  kind text NOT NULL CHECK (kind IN ('update','clarify','retire')),
  proposed_claim text,
  reason text NOT NULL,
  evidence text,
  impact jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','rejected')),
  owner_member_id text REFERENCES members(id),
  requested_by text NOT NULL,
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  result_statement_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);
CREATE INDEX dna_change_requests_statement_idx ON dna_change_requests (tenant_id, statement_id, created_at DESC);

SELECT taki_enable_rls();
