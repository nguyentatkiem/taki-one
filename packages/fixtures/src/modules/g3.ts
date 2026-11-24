/** Fixtures bổ sung của nhóm G3 (chỉ nhóm G3 sửa file này). Bảng mới phải khai báo trong extraOrder. */
import type { Row } from "../util";

/**
 * Tuyên bố DNA minh hoạ ↔ câu hỏi khởi tạo (đặc tả mục 21) để tính độ đầy đủ theo trụ cột (tử số = câu hỏi đã có tuyên bố hiện hành).
 * Chỉ gắn khi nội dung tuyên bố trả lời đúng câu hỏi; tuyên bố mâu thuẫn (DNA-010, DNA-011) không gắn để không suy đoán.
 * Trụ cột Định hướng, Mô hình kinh doanh, Tổ chức không có tuyên bố nào: hiển thị "Chưa xác nhận" (không bịa sứ mệnh, số liệu).
 */
const STATEMENT_QUESTION: Record<string, string> = {
  "DNA-002": "dq_customer_1", // từ phỏng vấn da_001, Chờ xác minh
  "DNA-003": "dq_value_1", // danh mục sản phẩm/dịch vụ chuẩn nằm ở hệ nào
  "DNA-004": "dq_brand_1", // giọng văn theo kênh và đối tượng
  "DNA-006": "dq_operations_2", // đầu vào, đầu ra và bằng chứng hoàn tất
  "DNA-008": "dq_governance_1", // dữ liệu nào được AI đọc (chỉ nguồn đã duyệt)
  "DNA-009": "dq_governance_1" // dữ liệu bị cấm (tài liệu Mật)
};

const OVERRIDE_REASON: Record<string, string> = {
  ovr_001: "Marketing bổ sung giọng theo kênh, không thay giọng gốc của công ty",
  ovr_002: "Sales bổ sung từ vựng tư vấn đã được trưởng bộ phận duyệt",
  ovr_003: "Đề xuất cho agent tư vấn đọc thêm tài liệu Mật khi trả lời (minh hoạ đề xuất bị chặn)"
};

export const g3 = {
  key: "g3",
  extraOrder: ["dna_change_requests"] as string[],
  tables(_core: Record<string, Row[]>): Record<string, Row[]> {
    return {};
  },
  finalize(all: Record<string, Row[]>): void {
    for (const s of all["dna_statements"] ?? []) {
      const q = STATEMENT_QUESTION[String(s.code)];
      if (q && s.tenant_id === "tn_taki") s.question_id = q;
    }
    for (const a of all["dna_answers"] ?? []) if (!("source_anchor_id" in a)) a.source_anchor_id = null;
    for (const o of all["dna_overrides"] ?? []) {
      const r = OVERRIDE_REASON[String(o.id)];
      if (r) o.proposal_reason = r;
      if (o.status === "active" && o.decided_by) o.decision_reason = "Trường cho phép bổ sung ở tầng phòng ban";
    }
  }
};
