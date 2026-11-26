/**
 * Fixtures của nhóm G3 (Pipeline và cơ hội). Chỉ nhóm G3 sửa file này. Toàn bộ là DỮ LIỆU MÔ PHỎNG.
 * - Khách hàng/liên hệ riêng (cus_g3_*, con_g3_*) để không đổi phạm vi xem khách của dữ liệu xương sống.
 *   Mã khách dạng "KH-G3-xx" (không khớp mẫu PREFIX-số) để không đẩy số thứ tự mã khách tiếp theo của doanh nghiệp.
 * - Cơ hội phụ OPP-110..OPP-119 (B2B) và OPP-170..OPP-179 (B2C): nhiều giai đoạn, vài lần thắng/mất tháng 10-11/2026 có closures.
 *   Mã < OPP-205 nên mã cơ hội tiếp theo vẫn là OPP-206.
 * - Lý do mất "not_qualified": lead rác chưa đủ điều kiện, KHÔNG tính là cơ hội mất trong tỷ lệ thắng
 *   (closure.evidence.counts_in_win_rate = false); máy chủ chỉ cho dùng khi cơ hội chưa qua giai đoạn đầu.
 * Không có báo giá (bảng của G5): cơ hội thắng dùng bằng chứng thắng đã được trưởng nhóm duyệt (won_evidence).
 */
import { fold, normalizeEmail, normalizePhone } from "@taki/domain";
import { vn, type Row } from "../util";
import { M, PL, PRD, STG, T, TEAM } from "../ids";
import { STAGES } from "../world";

interface G3Customer { id: string; code: string; kind: "person" | "organization"; name: string; owner: string; team: string; region: string; created: string; contact: { id: string; name: string; email: string; phone: string; title?: string } }

const CUSTOMERS_G3: G3Customer[] = [
  { id: "cus_g3_namson", code: "KH-G3-01", kind: "organization", name: "Công ty Nam Sơn Logistics", owner: "tuan", team: TEAM.b2b, region: "Hải Phòng", created: "2026-10-01", contact: { id: "con_g3_namson", name: "Lương Văn Sơn", email: "son.luong@namson.example", phone: "0941 300 101", title: "Giám đốc vận hành" } },
  { id: "cus_g3_phucloc", code: "KH-G3-02", kind: "organization", name: "Công ty Phúc Lộc", owner: "tuan", team: TEAM.b2b, region: "Hà Nội", created: "2026-09-20", contact: { id: "con_g3_phucloc", name: "Trần Thị Lộc", email: "loc.tran@phucloc.example", phone: "0941 300 102", title: "Trưởng phòng Nhân sự" } },
  { id: "cus_g3_thienan", code: "KH-G3-03", kind: "organization", name: "Công ty Thiên Ân Media", owner: "minhanh", team: TEAM.b2b, region: "TP.HCM", created: "2026-10-25", contact: { id: "con_g3_thienan", name: "Phạm Thiên Ân", email: "an.pham@thienan.example", phone: "0941 300 103", title: "Giám đốc sáng tạo" } },
  { id: "cus_g3_kimngan", code: "KH-G3-04", kind: "organization", name: "Công ty Kim Ngân", owner: "tuan", team: TEAM.b2b, region: "Hà Nội", created: "2026-10-02", contact: { id: "con_g3_kimngan", name: "Đặng Kim Ngân", email: "ngan.dang@kimngan.example", phone: "0941 300 104", title: "Phó Giám đốc" } },
  { id: "cus_g3_truongthinh", code: "KH-G3-05", kind: "organization", name: "Công ty Trường Thịnh", owner: "hung", team: TEAM.b2b, region: "Bắc Ninh", created: "2026-11-05", contact: { id: "con_g3_truongthinh", name: "Hoàng Văn Thịnh", email: "thinh.hoang@truongthinh.example", phone: "0941 300 105", title: "Giám đốc kinh doanh" } },
  { id: "cus_g3_lananh", code: "KH-G3-06", kind: "person", name: "Trịnh Lan Anh", owner: "thao", team: TEAM.b2c, region: "Hà Nội", created: "2026-11-02", contact: { id: "con_g3_lananh", name: "Trịnh Lan Anh", email: "lananh@mail.example", phone: "0961 300 201" } },
  { id: "cus_g3_minhquan", code: "KH-G3-07", kind: "person", name: "Đoàn Minh Quân", owner: "duc", team: TEAM.b2c, region: "TP.HCM", created: "2026-10-10", contact: { id: "con_g3_minhquan", name: "Đoàn Minh Quân", email: "minhquan@mail.example", phone: "0961 300 202" } },
  { id: "cus_g3_thuydung", code: "KH-G3-08", kind: "person", name: "Vương Thuỳ Dung", owner: "thao", team: TEAM.b2c, region: "Đà Nẵng", created: "2026-11-15", contact: { id: "con_g3_thuydung", name: "Vương Thuỳ Dung", email: "thuydung@mail.example", phone: "0961 300 203" } },
  { id: "cus_g3_baongoc", code: "KH-G3-09", kind: "person", name: "Lâm Bảo Ngọc", owner: "duc", team: TEAM.b2c, region: "TP.HCM", created: "2026-10-12", contact: { id: "con_g3_baongoc", name: "Lâm Bảo Ngọc", email: "baongoc@mail.example", phone: "0961 300 204" } },
  { id: "cus_g3_hoangphuc", code: "KH-G3-10", kind: "person", name: "Tạ Hoàng Phúc", owner: "lan", team: TEAM.b2c, region: "Hà Nội", created: "2026-11-08", contact: { id: "con_g3_hoangphuc", name: "Tạ Hoàng Phúc", email: "hoangphuc@mail.example", phone: "0961 300 205" } },
  { id: "cus_g3_myduyen", code: "KH-G3-11", kind: "person", name: "Châu Mỹ Duyên", owner: "thao", team: TEAM.b2c, region: "Cần Thơ", created: "2026-10-20", contact: { id: "con_g3_myduyen", name: "Châu Mỹ Duyên", email: "myduyen@mail.example", phone: "0961 300 206" } }
];

interface G3Opp {
  id: string; code: string; name: string; customer: string; pipeline: string; owner: string; team: string; product: string; need: string; amount: string; close: string;
  history: [string, string][]; next?: [string, string]; dm?: boolean; dmUnknown?: boolean; reply?: string;
  status: "open" | "won" | "lost"; closed?: string; agreed?: string; reason?: string; note?: string; competitor?: string; evidenceNote?: string; nextPlan?: string; notQualified?: boolean;
}

const OPPS_G3: G3Opp[] = [
  // ---------- B2B (Coaching và triển khai AI)
  { id: "opp_g3_110", code: "OPP-110", name: "Coaching AI", customer: "cus_g3_namson", pipeline: PL.b2b, owner: "tuan", team: TEAM.b2b, product: PRD.coachingAi, need: "Chuẩn hoá điều phối kho bằng trợ lý AI cho quản lý ca", amount: "80000000", close: "2026-12-20", next: ["Gọi xác nhận lịch khảo sát", vn("2026-11-24", "10:00")], status: "open", history: [[STG.b2bDiscovery, vn("2026-11-19", "10:00")]], reply: vn("2026-11-20", "15:00") },
  { id: "opp_g3_111", code: "OPP-111", name: "Workshop AI nội bộ", customer: "cus_g3_phucloc", pipeline: PL.b2b, owner: "tuan", team: TEAM.b2b, product: PRD.workshop, need: "Workshop AI 1 ngày cho 30 nhân viên văn phòng", amount: "25000000", close: "2026-12-12", next: ["Gửi agenda workshop", vn("2026-11-25", "14:00")], status: "open", history: [[STG.b2bDiscovery, vn("2026-11-10", "09:00")], [STG.b2bQualified, vn("2026-11-13", "16:00")]], reply: vn("2026-11-21", "09:30") },
  { id: "opp_g3_112", code: "OPP-112", name: "Triển khai AI Agent", customer: "cus_g3_thienan", pipeline: PL.b2b, owner: "minhanh", team: TEAM.b2b, product: PRD.aiAgent, need: "Agent soạn kịch bản video và lịch đăng cho đội nội dung", amount: "150000000", close: "2027-01-20", next: ["Demo Agent soạn kịch bản cho khách", vn("2026-11-27", "09:00")], dm: true, status: "open", history: [[STG.b2bDiscovery, vn("2026-10-30", "10:00")], [STG.b2bQualified, vn("2026-11-02", "14:00")], [STG.b2bSolution, vn("2026-11-06", "11:00")]], reply: vn("2026-11-19", "10:00") },
  { id: "opp_g3_113", code: "OPP-113", name: "Coaching AI", customer: "cus_g3_kimngan", pipeline: PL.b2b, owner: "tuan", team: TEAM.b2b, product: PRD.coachingAi, need: "Coaching AI cho ban điều hành 6 người", amount: "80000000", close: "2026-11-20", next: ["Gửi tài liệu giới thiệu coaching", vn("2026-11-21", "10:00")], status: "open", history: [[STG.b2bDiscovery, vn("2026-11-03", "09:00")]], reply: vn("2026-11-05", "16:00") },
  { id: "opp_g3_114", code: "OPP-114", name: "Workshop AI cho đội kinh doanh", customer: "cus_g3_truongthinh", pipeline: PL.b2b, owner: "hung", team: TEAM.b2b, product: PRD.workshop, need: "Workshop AI cho 20 nhân viên kinh doanh khu vực phía Bắc", amount: "25000000", close: "2026-12-05", next: ["Chốt ngày tổ chức với khách", vn("2026-11-26", "15:00")], dmUnknown: true, status: "open", history: [[STG.b2bDiscovery, vn("2026-11-05", "11:00")], [STG.b2bQualified, vn("2026-11-10", "10:00")], [STG.b2bSolution, vn("2026-11-18", "16:00")]], reply: vn("2026-11-20", "11:00") },
  { id: "opp_g3_115", code: "OPP-115", name: "Workshop AI nội bộ", customer: "cus_g3_namson", pipeline: PL.b2b, owner: "tuan", team: TEAM.b2b, product: PRD.workshop, need: "Workshop AI cho khối văn phòng", amount: "25000000", close: "2026-10-25", dm: true, status: "won", closed: vn("2026-10-22", "16:00"), agreed: "25000000", evidenceNote: "Hợp đồng nguyên tắc khách ký ngày 22/10 (mô phỏng)", history: [[STG.b2bDiscovery, vn("2026-10-01", "10:00")], [STG.b2bQualified, vn("2026-10-06", "10:00")], [STG.b2bSolution, vn("2026-10-12", "10:00")], [STG.b2bWon, vn("2026-10-22", "16:00")]] },
  { id: "opp_g3_116", code: "OPP-116", name: "Coaching AI", customer: "cus_g3_phucloc", pipeline: PL.b2b, owner: "tuan", team: TEAM.b2b, product: PRD.coachingAi, need: "Coaching AI cho đội nhân sự", amount: "80000000", close: "2026-10-20", status: "lost", closed: vn("2026-10-15", "11:00"), reason: "competitor", competitor: "Đơn vị đào tạo khác (mô phỏng)", note: "Khách chọn đơn vị có lịch học buổi tối phù hợp hơn", nextPlan: "Mời khách tham dự workshop miễn phí quý 1/2027", history: [[STG.b2bDiscovery, vn("2026-09-22", "10:00")], [STG.b2bQualified, vn("2026-09-26", "10:00")], [STG.b2bSolution, vn("2026-10-02", "10:00")], [STG.b2bLost, vn("2026-10-15", "11:00")]] },
  { id: "opp_g3_117", code: "OPP-117", name: "Triển khai AI Agent", customer: "cus_g3_kimngan", pipeline: PL.b2b, owner: "tuan", team: TEAM.b2b, product: PRD.aiAgent, need: "Agent đối soát chứng từ kế toán", amount: "150000000", close: "2026-11-30", status: "lost", closed: vn("2026-11-06", "15:30"), reason: "no_budget", note: "Ngân sách năm 2026 đã chốt, khách hẹn xem lại tháng 2/2027", nextPlan: "Liên hệ lại tháng 2/2027", history: [[STG.b2bDiscovery, vn("2026-10-05", "10:00")], [STG.b2bQualified, vn("2026-10-09", "10:00")], [STG.b2bLost, vn("2026-11-06", "15:30")]] },
  { id: "opp_g3_118", code: "OPP-118", name: "Workshop AI nội bộ", customer: "cus_g3_thienan", pipeline: PL.b2b, owner: "minhanh", team: TEAM.b2b, product: PRD.workshop, need: "Workshop AI cho đội nội dung 15 người", amount: "25000000", close: "2026-11-15", dm: true, status: "won", closed: vn("2026-11-12", "17:00"), agreed: "25000000", evidenceNote: "Email xác nhận đặt lịch và điều khoản của khách (mô phỏng)", history: [[STG.b2bDiscovery, vn("2026-10-26", "10:00")], [STG.b2bQualified, vn("2026-10-28", "10:00")], [STG.b2bSolution, vn("2026-11-03", "10:00")], [STG.b2bWon, vn("2026-11-12", "17:00")]] },
  { id: "opp_g3_119", code: "OPP-119", name: "Coaching AI", customer: "cus_g3_truongthinh", pipeline: PL.b2b, owner: "tuan", team: TEAM.b2b, product: PRD.coachingAi, need: "Đăng ký thử từ form, chưa xác minh được nhu cầu", amount: "80000000", close: "2026-12-31", status: "lost", closed: vn("2026-11-17", "10:00"), reason: "not_qualified", note: "Form đăng ký trùng, người liên hệ xác nhận không có nhu cầu coaching", notQualified: true, history: [[STG.b2bDiscovery, vn("2026-11-12", "09:00")], [STG.b2bLost, vn("2026-11-17", "10:00")]] },
  // ---------- B2C (khoá học)
  { id: "opp_g3_170", code: "OPP-170", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", customer: "cus_g3_lananh", pipeline: PL.b2c, owner: "thao", team: TEAM.b2c, product: PRD.aiOwner, need: "Dùng AI viết nội dung cho cửa hàng hoa", amount: "12000000", close: "2026-12-05", next: ["Gọi xác minh lịch học phù hợp", vn("2026-11-23", "15:00")], status: "open", history: [[STG.b2cVerify, vn("2026-11-20", "10:00")]] },
  { id: "opp_g3_171", code: "OPP-171", name: "Khoá 10X Sales", customer: "cus_g3_minhquan", pipeline: PL.b2c, owner: "duc", team: TEAM.b2c, product: PRD.tenX, need: "Nâng tỷ lệ chốt cho đội bán hàng online 5 người", amount: "9000000", close: "2026-12-01", next: ["Tư vấn lộ trình 10X Sales qua điện thoại", vn("2026-11-24", "09:30")], status: "open", history: [[STG.b2cVerify, vn("2026-11-14", "10:00")], [STG.b2cConsult, vn("2026-11-17", "10:00")]], reply: vn("2026-11-21", "20:00") },
  { id: "opp_g3_172", code: "OPP-172", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", customer: "cus_g3_thuydung", pipeline: PL.b2c, owner: "thao", team: TEAM.b2c, product: PRD.aiOwner, need: "Ứng dụng AI cho homestay: trả lời khách và quản lý đặt phòng", amount: "12000000", close: "2026-11-30", next: ["Gửi đề xuất lịch học và ưu đãi", vn("2026-11-25", "10:00")], status: "open", history: [[STG.b2cVerify, vn("2026-11-15", "10:00")], [STG.b2cConsult, vn("2026-11-17", "10:00")], [STG.b2cProposal, vn("2026-11-20", "14:00")]], reply: vn("2026-11-22", "19:00") },
  { id: "opp_g3_173", code: "OPP-173", name: "Khoá 10X Sales", customer: "cus_g3_baongoc", pipeline: PL.b2c, owner: "duc", team: TEAM.b2c, product: PRD.tenX, need: "Kỹ năng chốt sale cho shop mỹ phẩm", amount: "9000000", close: "2026-10-30", status: "won", closed: vn("2026-10-27", "20:00"), agreed: "9000000", evidenceNote: "Khách xác nhận đăng ký qua email (mô phỏng)", history: [[STG.b2cVerify, vn("2026-10-12", "10:00")], [STG.b2cConsult, vn("2026-10-14", "10:00")], [STG.b2cProposal, vn("2026-10-20", "10:00")], [STG.b2cWon, vn("2026-10-27", "20:00")]] },
  { id: "opp_g3_174", code: "OPP-174", name: "Gia hạn cộng đồng doanh nhân 12 tháng", customer: "cus_g3_hoangphuc", pipeline: PL.b2c, owner: "lan", team: TEAM.b2c, product: PRD.community, need: "Tham gia cộng đồng để kết nối nhà phân phối", amount: "6000000", close: "2026-12-10", next: ["Gửi lịch sinh hoạt cộng đồng tháng 12", vn("2026-11-28", "10:00")], status: "open", history: [[STG.b2cVerify, vn("2026-11-08", "10:00")], [STG.b2cConsult, vn("2026-11-11", "10:00")]] },
  { id: "opp_g3_175", code: "OPP-175", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", customer: "cus_g3_myduyen", pipeline: PL.b2c, owner: "thao", team: TEAM.b2c, product: PRD.aiOwner, need: "Học AI cho kinh doanh mỹ phẩm online", amount: "12000000", close: "2026-11-10", status: "lost", closed: vn("2026-11-10", "18:00"), reason: "price", note: "Khách thấy học phí cao so với ngân sách cá nhân tháng này", nextPlan: "Gửi thông tin lớp ưu đãi khi có", history: [[STG.b2cVerify, vn("2026-10-20", "10:00")], [STG.b2cConsult, vn("2026-10-23", "10:00")], [STG.b2cProposal, vn("2026-10-28", "10:00")], [STG.b2cLost, vn("2026-11-10", "18:00")]] },
  { id: "opp_g3_176", code: "OPP-176", name: "Khoá 10X Sales", customer: "cus_g3_lananh", pipeline: PL.b2c, owner: "thao", team: TEAM.b2c, product: PRD.tenX, need: "Kỹ năng bán hàng cho nhân viên cửa hàng", amount: "9000000", close: "2026-11-20", status: "won", closed: vn("2026-11-16", "21:00"), agreed: "9000000", evidenceNote: "Khách xác nhận đăng ký qua tin nhắn email (mô phỏng)", history: [[STG.b2cVerify, vn("2026-11-02", "10:00")], [STG.b2cConsult, vn("2026-11-05", "10:00")], [STG.b2cProposal, vn("2026-11-09", "10:00")], [STG.b2cWon, vn("2026-11-16", "21:00")]] },
  { id: "opp_g3_177", code: "OPP-177", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", customer: "cus_g3_minhquan", pipeline: PL.b2c, owner: "duc", team: TEAM.b2c, product: PRD.aiOwner, need: "Ứng dụng AI cho quản lý đơn hàng", amount: "12000000", close: "2026-11-05", status: "lost", closed: vn("2026-10-30", "17:00"), reason: "timing", note: "Khách đang chuyển kho, hẹn học khoá sau", nextPlan: "Liên hệ lại tháng 1/2027", history: [[STG.b2cVerify, vn("2026-10-10", "10:00")], [STG.b2cConsult, vn("2026-10-14", "10:00")], [STG.b2cLost, vn("2026-10-30", "17:00")]] },
  { id: "opp_g3_178", code: "OPP-178", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", customer: "cus_g3_baongoc", pipeline: PL.b2c, owner: "duc", team: TEAM.b2c, product: PRD.aiOwner, need: "Mở rộng: dùng AI làm nội dung livestream", amount: "12000000", close: "2026-12-15", next: ["Hỏi lịch học khách mong muốn", vn("2026-11-26", "10:00")], status: "open", history: [[STG.b2cVerify, vn("2026-11-21", "10:00")]] }
];

const LOSS_REASON_NOT_QUALIFIED = { id: "lr_not_qualified", tenant_id: T, code: "not_qualified", label: "Chưa đủ điều kiện (lead rác, không tính là cơ hội mất)", requires_competitor: false, active: true, position: 7 };

export function tables(_world: Record<string, Row[]>): Record<string, Row[]> {
  const customers: Row[] = [];
  const contacts: Row[] = [];
  for (const c of CUSTOMERS_G3) {
    const at = vn(c.created, "10:00");
    const ph = normalizePhone(c.contact.phone);
    const em = normalizeEmail(c.contact.email);
    customers.push({
      id: c.id, tenant_id: T, code: c.code, kind: c.kind, display_name: c.name, contact_id: c.contact.id, account_id: null, owner_id: M(c.owner), team_id: c.team, lifecycle: OPPS_G3.some((o) => o.customer === c.id && o.status === "won") ? "customer" : "prospect",
      segment: c.kind === "organization" ? "B2B" : "B2C", region: c.region, tags: ["Mô phỏng G3"], source_lead_id: null, merged_into_id: null, is_test: false,
      search_text: fold(`${c.code} ${c.name} ${c.contact.name} ${c.contact.email} ${ph.e164 ?? ""}`), created_by: M(c.owner), created_at: at, updated_at: at, version: 1
    });
    contacts.push({
      id: c.contact.id, tenant_id: T, customer_id: c.id, display_name: c.contact.name, email: c.contact.email, email_norm: em.normalized, phone: c.contact.phone, phone_norm: ph.e164, phone_raw: c.contact.phone, phone_shared: false, verified_at: at,
      title: c.contact.title ?? null, city: c.region, search_text: fold(`${c.contact.name} ${c.contact.email} ${ph.e164 ?? ""} ${c.contact.title ?? ""}`), merged_into_id: null, created_by: M(c.owner), created_at: at, updated_at: at, version: 1
    });
  }
  const prob = (stage: string) => STAGES.find((s) => s.id === stage)?.prob ?? "0";
  const opportunities: Row[] = [];
  const opportunity_stage_history: Row[] = [];
  const opportunity_closures: Row[] = [];
  for (const o of OPPS_G3) {
    const cust = CUSTOMERS_G3.find((c) => c.id === o.customer)!;
    const created = o.history[0][1];
    const last = o.history[o.history.length - 1];
    const version = o.history.length;
    const wonEvidence = o.status === "won" ? { kind: "approved_evidence", note: o.evidenceNote ?? "Bằng chứng khách chấp nhận (mô phỏng)", amount: o.agreed, approved_by: M("hung"), approved_at: o.closed, approval_id: null, requested_by: M(o.owner) } : null;
    opportunities.push({
      id: o.id, tenant_id: T, code: o.code, name: o.name, customer_id: o.customer, contact_id: cust.contact.id, account_id: null, pipeline_id: o.pipeline, stage_id: last[0], owner_id: M(o.owner), team_id: o.team,
      product_interest: o.product, need: o.need, amount: o.amount, currency: "VND", expected_close_date: o.close, next_action: o.next?.[0] ?? null, next_action_due_at: o.next?.[1] ?? null,
      decision_maker_contact_id: o.dm ? cust.contact.id : null, decision_maker_state: o.dm ? "known" : o.dmUnknown ? "unknown_declared" : null,
      status: o.status, agreed_amount: o.agreed ?? null, closed_at: o.closed ?? null, close_reason_code: o.reason ?? null, close_note: o.note ?? (o.status === "won" ? o.evidenceNote ?? null : null), competitor: o.competitor ?? null,
      won_evidence: wonEvidence, stage_entered_at: last[1], last_activity_at: o.reply ?? last[1], last_customer_reply_at: o.reply ?? null, source_lead_id: null, original_opportunity_id: null, renewal_reason: null, is_test: false,
      search_text: fold(`${o.code} ${o.name} ${cust.name}`), created_by: M(o.owner), created_at: created, updated_at: last[1], version
    });
    o.history.forEach(([stage, at], i) => opportunity_stage_history.push({ id: `osh_${o.id}_${i + 1}`, tenant_id: T, opportunity_id: o.id, from_stage_id: i ? o.history[i - 1][0] : null, to_stage_id: stage, amount: o.amount, probability: prob(stage), changed_by: M(o.owner), changed_at: at, note: i ? null : "Tạo cơ hội" }));
    if (o.status !== "open") {
      opportunity_closures.push({
        id: `clo_${o.id.slice(4)}_${o.status}`, tenant_id: T, opportunity_id: o.id, outcome: o.status, amount: o.status === "won" ? o.agreed : o.amount, currency: "VND", reason_code: o.reason ?? null,
        note: o.note ?? o.evidenceNote ?? null, competitor: o.competitor ?? null,
        evidence: o.status === "won" ? { kind: "approved_evidence", note: o.evidenceNote ?? null, approved_by: M("hung") } : { next_plan: o.nextPlan ?? null, counts_in_win_rate: !o.notQualified },
        opportunity_version: version, closed_by: M(o.owner), closed_at: o.closed
      });
    }
  }
  return { customers, contacts, opportunities, opportunity_stage_history, opportunity_closures, loss_reasons: [LOSS_REASON_NOT_QUALIFIED] };
}

export const extraOrder: string[] = [];
