/**
 * Fixtures bổ sung của nhóm màn G1 (xem docs/DEV_GUIDE.md). Chỉ nhóm G1 sửa file này.
 * Trả về các dòng cần chèn thêm theo bảng; extraOrder liệt kê bảng mới do migration 051_g1.sql tạo.
 * Dữ liệu minh hoạ, không phải tài khoản thật.
 */
import { P, T, U } from "../core";
import { daysAgo, sha, type Row } from "../util";

export const extraOrder: string[] = ["claim_reviews"];

export function tables(): Record<string, Row[]> {
  const tn = T.taki;
  // Kế hoạch năng lực tháng 12/2026 cho TAKI Academy: expert là nút thắt (4 giờ/tháng).
  const capRow = (role: string, hours: number, note: string | null = null) => ({ id: `cap_academy_202612_${role}`, tenant_id: tn, project_id: P.academy, month: "2026-12", role, hours_capacity: hours, note });

  // Lịch sử phiên bản mục tiêu (bất biến). Mục tiêu đã duyệt có 2 phiên bản: tạo và duyệt.
  const goalSnap = (goal_id: string, version: number, label: string, baseline: number | null, target: number, status: string, author: string, at: string) =>
    ({ id: `grv_${goal_id}_v${version}`, tenant_id: tn, goal_id, version, snapshot: { label, baseline, target, status, period_start: "2026-10-01", period_end: "2027-03-31" }, author_id: author, created_at: at });

  const review = (id: string, claim_id: string, decision: string, note: string, reviewer: string, version: number, from: string | null, to: string | null, at: string, type = "user") =>
    ({ id, tenant_id: tn, claim_id, decision, note, reviewer_id: reviewer, reviewer_type: type, claim_version: version, from_status: from, to_status: to, created_at: at });

  return {
    capacity_plans: [
      capRow("writer", 100),
      capRow("editor", 24, "Biên tập viên kiêm nhiệm hai dự án"),
      capRow("expert", 4, "Chuyên gia chỉ duyệt được khoảng 4 giờ/tháng"),
      capRow("technical", 40),
      capRow("developer", 20),
      capRow("publisher", 12)
    ],
    goal_revisions: [
      goalSnap("goal_qualified", 1, "Lead đủ chuẩn từ organic mỗi tháng", 290, 450, "draft", U.lan, daysAgo(55)),
      goalSnap("goal_qualified", 2, "Lead đủ chuẩn từ organic mỗi tháng", 290, 450, "approved", U.bao, daysAgo(50)),
      goalSnap("goal_revenue", 1, "Doanh thu thuần phân bổ cho SEO mỗi tháng", 420_000_000, 650_000_000, "draft", U.lan, daysAgo(55)),
      goalSnap("goal_revenue", 2, "Doanh thu thuần phân bổ cho SEO mỗi tháng", 420_000_000, 650_000_000, "approved", U.bao, daysAgo(50)),
      goalSnap("goal_clicks", 1, "Clicks GSC (Domain property) mỗi 28 ngày", 44_500, 60_000, "draft", U.lan, daysAgo(55)),
      goalSnap("goal_clicks", 2, "Clicks GSC (Domain property) mỗi 28 ngày", 44_500, 60_000, "approved", U.bao, daysAgo(50)),
      goalSnap("goal_published", 1, "Bài đạt cổng chất lượng được đăng mỗi tháng", 6, 10, "draft", U.lan, daysAgo(55))
    ],
    // Bản danh mục khoá học cũ đã bị bản 2026 thay thế (để so sánh phiên bản ở S05).
    source_documents: [
      {
        id: "doc_course_catalog_2025", tenant_id: tn, project_id: P.academy, title: "Danh mục khoá học 2025 (minh hoạ)", kind: "product_doc", owner_user_id: U.hoa, rights: "public", locale: "vi-VN",
        effective_from: "2025-01-01", effective_until: "2025-12-31", review_due: "2025-12-31", checksum: sha("doc_course_catalog_2025"), trust_level: "official", state: "superseded", revision: 1, revoked_reason: null,
        storage_ref: `obj://${tn}/knowledge/doc_course_catalog_2025.pdf`, injection_flags: [], created_at: daysAgo(400), updated_at: daysAgo(90), version: 2,
        topic: "product", reviewed_by: U.hoa, reviewed_at: daysAgo(390), supersedes_id: null, superseded_by_id: "doc_course_catalog", char_count: 118
      }
    ],
    source_chunks: [
      { id: "chk_catalog_2025_1", tenant_id: tn, document_id: "doc_course_catalog_2025", revision: 1, locator: "trang 2, mục 1", text: "Khoá AI Agent cho doanh nghiệp học theo bài giảng ghi sẵn, học viên tự thực hành sau mỗi buổi.", effective: false, terms: ["ai agent", "khoá học"] }
    ],
    claim_reviews: [
      review("crv_course_created", "clm_course_format", "created", "Tạo claim từ danh mục khoá học", U.thu, 1, null, "needs_evidence", daysAgo(30)),
      review("crv_course_verify", "clm_course_format", "verify", "Khớp danh mục khoá học 2026, trang 2 mục 1", U.hoa, 1, "needs_evidence", "verified", daysAgo(8)),
      review("crv_draft_verify", "clm_draft_review", "verify", "Khớp hỏi đáp chuyên gia câu 4", U.hoa, 1, "needs_evidence", "verified", daysAgo(8)),
      review("crv_price_dispute", "clm_price_minhtri", "dispute", "Hai bảng giá cùng hiệu lực ghi hai mức khác nhau; chờ owner xác nhận", U.hoa, 1, "needs_evidence", "disputed", daysAgo(6)),
      review("crv_relearn_revoke", "clm_relearn", "revoke", "Nguồn 'Chính sách học lại 2025' bị thu hồi", U.hoa, 1, "verified", "revoked", daysAgo(2)),
      review("crv_student_created", "clm_student_lead", "created", "Agent đề xuất từ bản nháp bài viết; chưa có nguồn", U.agent, 1, null, "needs_evidence", daysAgo(30), "agent")
    ]
  };
}
