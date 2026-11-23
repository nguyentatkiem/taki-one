/**
 * Fixtures của nhóm G1 (lead, nhập CSV, chia lead, chấm điểm). Chỉ nhóm G1 sửa file này.
 * Bổ sung 30 lead mô phỏng LD-121..LD-150 (tháng 10-11/2026, đa nguồn, đa trạng thái, UTM chiến dịch cmp_*),
 * một batch CSV đã ghi (tháng 10) và một batch đã xem trước chưa ghi (có dòng lỗi + dòng nghi trùng), lịch sử chủ sở hữu,
 * lịch sử nhận sự kiện (có lần form gửi lại), touchpoint và một cặp gợi ý trùng theo email. Không sửa dòng xương sống.
 * Toàn bộ là dữ liệu GIẢ LẬP, không phải khách hàng hay số liệu thật.
 */
import { addBusinessMinutes, DEFAULT_SCORE_RULES, fold, leadFacts, LEAD_FACT_LABELS, normalizeEmail, normalizePhone, scoreLead } from "@taki/domain";
import { CALENDAR } from "../world";
import { CMP, LEAD, M, PRD, RR, T, TEAM } from "../ids";
import { sha, vn, type Row } from "../util";

interface Spec {
  n: number;
  kind: "b2c" | "b2b";
  name: string;
  org?: string;
  title?: string;
  email?: string;
  phone?: string;
  region?: string;
  source: string;
  system: string;
  ext?: string;
  received: string;
  need?: string;
  product?: string;
  team?: string;
  owner?: string;
  status: string;
  assigned?: string;
  accepted?: string;
  attempt?: string;
  connected?: string;
  qual?: Record<string, unknown>;
  eng?: Record<string, unknown>;
  utm?: Record<string, string>;
  campaign?: string;
  next?: [string, string];
  reason?: string;
  queue?: string;
  duty?: string;
  rule?: string;
  batch?: string;
  creator?: string;
  /** Chuyển chủ trước đó: [người cũ, thời điểm, lý do, người chuyển] */
  transfer?: [string, string, string, string];
}

const G = { utm_source: "google", utm_medium: "cpc", utm_campaign: "coaching-ai-q4" };
const FB10 = { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "khoa-ai-t10" };
const FB = { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "khoa-ai-t11" };
const SEO = { utm_source: "google", utm_medium: "organic" };

const BATCH_OCT = "imp_g1_oct";
const BATCH_NOV = "imp_g1_2111";

const SPECS: Spec[] = [
  { n: 121, kind: "b2b", name: "Hoàng Văn Thịnh", org: "Công ty Thịnh Phát", title: "Giám đốc", email: "thinh.hoang@thinhphat.example", phone: "0936 100 121", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261006-03", received: vn("2026-10-06", "10:12"), need: "Coaching AI cho đội quản lý cấp trung", product: PRD.coachingAi, team: TEAM.b2b, owner: "minhanh", status: "verifying", assigned: vn("2026-10-06", "10:13"), accepted: vn("2026-10-06", "10:20"), attempt: vn("2026-10-06", "10:35"), connected: vn("2026-10-06", "10:35"), qual: { problem: "Quản lý cấp trung chưa dùng AI trong báo cáo", decision_role: "decision_maker", company_size: "50-200", scope: "unknown", timing: "Q1/2027", budget: "unknown" }, eng: { replied: true }, utm: G, campaign: CMP.aiB2b, rule: RR.b2b, next: ["Gửi tài liệu giới thiệu chương trình coaching", vn("2026-11-24", "10:00")] },
  { n: 122, kind: "b2b", name: "Trịnh Thu Phương", org: "Công ty Phương Nam Retail", title: "Trưởng phòng Đào tạo", email: "phuong.trinh@phuongnam.example", phone: "0936 100 122", region: "TP.HCM", source: "affiliate", system: "affiliate_portal", ext: "aff-20261009-11", received: vn("2026-10-09", "14:20"), need: "Workshop AI cho 30 cửa hàng trưởng", product: PRD.workshop, team: TEAM.b2b, owner: "tuan", status: "qualified", assigned: vn("2026-10-09", "14:21"), accepted: vn("2026-10-09", "14:30"), attempt: vn("2026-10-09", "14:45"), connected: vn("2026-10-09", "14:45"), qual: { problem: "Cửa hàng trưởng mất nhiều giờ làm báo cáo", decision_role: "influencer", company_size: "200+", scope: "30 cửa hàng trưởng", timing: "Tháng 12/2026", budget: "unknown" }, eng: { replied: true, pricing_page_views: 2 }, rule: RR.b2b, next: ["Hẹn demo với Giám đốc vận hành", vn("2026-11-25", "14:00")] },
  { n: 123, kind: "b2c", name: "Đoàn Minh Tâm", email: "minhtam.doan@mail.example", phone: "0936 100 123", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261012-08", received: vn("2026-10-12", "20:40"), need: "Học AI để viết kịch bản bán hàng livestream", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "unqualified", assigned: vn("2026-10-12", "20:41"), accepted: vn("2026-10-13", "08:35"), attempt: vn("2026-10-13", "08:50"), connected: vn("2026-10-13", "08:50"), qual: { goal: "Học miễn phí", fit: "Chưa phù hợp" }, utm: FB10, campaign: CMP.fbCourse, rule: RR.b2c, reason: "Chỉ tìm khoá miễn phí, chưa có nhu cầu trả phí" },
  { n: 124, kind: "b2c", name: "Vi Thị Hồng", email: "vihong@mail.example", phone: "0936 100 124", region: "Đà Nẵng", source: "form", system: "website_form", ext: "wf-20261015-02", received: vn("2026-10-15", "09:05"), need: "Khoá 10X Sales cho chủ shop mỹ phẩm", product: PRD.tenX, team: TEAM.b2c, owner: "duc", status: "nurturing", assigned: vn("2026-10-15", "09:06"), accepted: vn("2026-10-15", "09:15"), attempt: vn("2026-10-15", "09:30"), connected: vn("2026-10-15", "09:30"), qual: { goal: "Tăng tỉ lệ chốt đơn online", fit: "Phù hợp", schedule: "unknown" }, utm: FB10, campaign: CMP.fbCourse, rule: RR.b2c, reason: "Khách hẹn sau khi kết thúc mùa cao điểm", next: ["Gọi lại hỏi lịch học tháng 1", vn("2026-12-15", "09:00")] },
  { n: 125, kind: "b2b", name: "Lưu Đức Mạnh", org: "Công ty Mạnh Cường Logistics", title: "Phó giám đốc", email: "manh.luu@manhcuong.example", phone: "0936 100 125", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261020-14", received: vn("2026-10-20", "15:30"), need: "Triển khai AI Agent theo dõi đơn vận chuyển", product: PRD.aiAgent, team: TEAM.b2b, owner: "tuan", status: "verifying", assigned: vn("2026-10-20", "15:31"), accepted: vn("2026-10-20", "15:40"), attempt: vn("2026-10-20", "16:00"), qual: { problem: "Theo dõi đơn vận chuyển thủ công", decision_role: "decision_maker", company_size: "200+", scope: "unknown", timing: "unknown", budget: "unknown" }, utm: SEO, campaign: CMP.seo, rule: RR.b2b, next: ["Gọi xác minh quy mô đơn hàng mỗi ngày", vn("2026-11-23", "15:00")] },
  { n: 126, kind: "b2b", name: "Nghiêm Thị Lan Anh", org: "Công ty Lan Anh Pharma", title: "Giám đốc nhân sự", email: "lananh.nghiem@lananh.example", phone: "0936 100 126", region: "Hà Nội", source: "referral", system: "manual", received: vn("2026-10-24", "11:00"), need: "Coaching AI cho khối văn phòng 60 người", product: PRD.coachingAi, team: TEAM.b2b, owner: "minhanh", status: "qualified", assigned: vn("2026-10-24", "11:01"), accepted: vn("2026-10-24", "11:05"), attempt: vn("2026-10-24", "11:20"), connected: vn("2026-10-24", "11:20"), qual: { problem: "Khối văn phòng xử lý giấy tờ thủ công", decision_role: "decision_maker", company_size: "50-200", scope: "60 nhân sự văn phòng", timing: "Tháng 1/2027", budget: "Khoảng 80 triệu (khách tự nêu)" }, eng: { replied: true, pricing_page_views: 3 }, creator: "minhanh", next: ["Chuẩn bị đề xuất và chuyển thành cơ hội", vn("2026-11-24", "09:30")] },
  { n: 127, kind: "b2c", name: "Phí Văn Khoa", email: "vankhoa@mail.example", phone: "0936 100 127", region: "TP.HCM", source: "connector", system: "fb_lead_ads", ext: "fbl-20261027-31", received: vn("2026-10-27", "13:10"), need: "Khoá AI cho chủ quán ăn", product: PRD.aiOwner, team: TEAM.b2c, owner: "duc", status: "unreachable", assigned: vn("2026-10-27", "13:11"), accepted: vn("2026-10-27", "13:20"), attempt: vn("2026-10-27", "13:30"), utm: FB10, campaign: CMP.fbCourse, rule: RR.b2c, reason: "Gọi 3 lần không nghe máy, email không phản hồi" },
  { n: 128, kind: "b2c", name: "Âu Thị Ngọc", email: "ngocau@mail.example", phone: "0936 100 128", region: "Hà Nội", source: "csv", system: "csv_import", ext: `${BATCH_OCT}:2`, received: vn("2026-10-29", "10:00"), need: "Gia hạn cộng đồng doanh nhân", product: PRD.community, team: TEAM.b2c, owner: "lan", status: "verifying", assigned: vn("2026-10-29", "10:01"), accepted: vn("2026-10-29", "10:10"), attempt: vn("2026-10-29", "10:30"), qual: { goal: "Duy trì kết nối cộng đồng" }, rule: RR.b2cCommunity, batch: BATCH_OCT, creator: "hoa", next: ["Gửi quyền lợi gia hạn 12 tháng", vn("2026-11-28", "10:00")] },
  { n: 129, kind: "b2c", name: "Tạ Quang Vinh", email: "quangvinh@mail.example", phone: "0936 100 129", region: "Hà Nội", source: "csv", system: "csv_import", ext: `${BATCH_OCT}:3`, received: vn("2026-10-29", "10:00"), need: "Khoá 10X Sales cho đội 3 người", product: PRD.tenX, team: TEAM.b2c, owner: "duc", status: "qualified", assigned: vn("2026-10-29", "10:01"), accepted: vn("2026-10-29", "10:20"), attempt: vn("2026-10-29", "10:40"), connected: vn("2026-10-29", "10:40"), qual: { goal: "Đào tạo đội bán hàng", fit: "Phù hợp", schedule: "Tối thứ 2, thứ 4" }, eng: { replied: true }, rule: RR.b2c, batch: BATCH_OCT, creator: "hoa", next: ["Gửi lịch khai giảng tháng 12", vn("2026-11-24", "10:00")] },
  { n: 130, kind: "b2c", name: "Mạc Thị Thanh", email: "thanhmac@mail.example", phone: "0936 100 130", region: "Hà Nội", source: "csv", system: "csv_import", ext: `${BATCH_OCT}:4`, received: vn("2026-10-29", "10:00"), need: "Học AI cho kinh doanh online", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "nurturing", assigned: vn("2026-10-29", "10:01"), accepted: vn("2026-10-29", "10:30"), attempt: vn("2026-10-29", "11:00"), connected: vn("2026-10-29", "11:00"), qual: { goal: "unknown" }, rule: RR.b2c, batch: BATCH_OCT, creator: "hoa", reason: "Đang cân nhắc giữa hai khoá", next: ["Mời tham dự buổi học thử", vn("2026-12-01", "19:30")] },
  { n: 131, kind: "b2b", name: "Châu Ngọc Hân", org: "Công ty Hân Gia", title: "Giám đốc", email: "han.chau@hangia.example", phone: "0936 100 131", region: "TP.HCM", source: "form", system: "website_form", ext: "wf-20261103-05", received: vn("2026-11-03", "09:40"), need: "Coaching AI cho ban điều hành", product: PRD.coachingAi, team: TEAM.b2b, owner: "minhanh", status: "nurturing", assigned: vn("2026-11-03", "09:41"), accepted: vn("2026-11-03", "09:50"), attempt: vn("2026-11-03", "10:05"), connected: vn("2026-11-03", "10:05"), qual: { problem: "unknown", decision_role: "decision_maker", company_size: "10-50", scope: "unknown", timing: "Năm 2027", budget: "unknown" }, utm: G, campaign: CMP.aiB2b, rule: RR.b2b, reason: "Ngân sách năm sau mới duyệt", next: ["Gửi bản tin case study tháng 12", vn("2026-12-10", "09:00")] },
  { n: 132, kind: "b2c", name: "Kha Thị Mai", email: "khamai@mail.example", phone: "0936 100 132", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261105-17", received: vn("2026-11-05", "21:30"), need: "Khoá AI cho chủ spa", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "verifying", assigned: vn("2026-11-05", "21:31"), accepted: vn("2026-11-06", "08:40"), attempt: vn("2026-11-06", "08:55"), qual: { goal: "Chăm sóc khách spa bằng AI" }, utm: FB, campaign: CMP.fbCourse, rule: RR.b2c, next: ["Gọi lại tư vấn lịch học tối", vn("2026-11-23", "16:30")] },
  { n: 133, kind: "b2b", name: "Ông Văn Đạt", org: "Công ty Đạt Thành Xây dựng", title: "Trưởng phòng Kế hoạch", email: "dat.ong@datthanh.example", phone: "0936 100 133", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261108-09", received: vn("2026-11-08", "10:15"), need: "AI Agent tổng hợp tiến độ công trình", product: PRD.aiAgent, team: TEAM.b2b, owner: "tuan", status: "unqualified", assigned: vn("2026-11-08", "10:16"), accepted: vn("2026-11-09", "08:35"), attempt: vn("2026-11-09", "08:50"), connected: vn("2026-11-09", "08:50"), qual: { problem: "Tổng hợp tiến độ thủ công", decision_role: "user", company_size: "10-50" }, utm: G, campaign: CMP.aiB2b, rule: RR.b2b, reason: "Người liên hệ không có vai trò quyết định, công ty chưa có kế hoạch" },
  { n: 134, kind: "b2c", name: "Thạch Bảo Ngọc", email: "baongoc@mail.example", phone: "0936 100 134", region: "TP.HCM", source: "affiliate", system: "affiliate_portal", ext: "aff-20261110-02", received: vn("2026-11-10", "14:00"), need: "Khoá 10X Sales để tăng doanh số cửa hàng", product: PRD.tenX, team: TEAM.b2c, owner: "duc", status: "verifying", assigned: vn("2026-11-10", "14:01"), accepted: vn("2026-11-10", "14:10"), attempt: vn("2026-11-10", "14:30"), qual: { goal: "Tăng doanh số cửa hàng", schedule: "unknown" }, rule: RR.b2c, next: ["Gửi lịch học thử", vn("2026-11-23", "16:00")] },
  { n: 135, kind: "b2c", name: "Quách Gia Huy", email: "giahuy@mail.example", phone: "0936 100 135", region: "Hà Nội", source: "connector", system: "fb_lead_ads", ext: "fbl-20261112-07", received: vn("2026-11-12", "12:20"), need: "Học AI làm nội dung bán hàng", product: PRD.aiOwner, team: TEAM.b2c, owner: "lan", status: "verifying", assigned: vn("2026-11-12", "12:21"), accepted: vn("2026-11-12", "13:35"), attempt: vn("2026-11-12", "13:50"), qual: { goal: "Làm nội dung bán hàng" }, utm: FB, campaign: CMP.fbCourse, rule: RR.b2c, next: ["Gọi tư vấn lịch học", vn("2026-11-24", "10:00")] },
  { n: 136, kind: "b2b", name: "Lạc Thị Thu", org: "Công ty Thu Hà Foods", title: "Giám đốc kinh doanh", email: "thu.lac@thuha.example", phone: "0936 100 136", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261116-11", received: vn("2026-11-16", "15:00"), need: "Workshop AI cho đội kinh doanh 25 người", product: PRD.workshop, team: TEAM.b2b, owner: "tuan", status: "qualified", assigned: vn("2026-11-16", "15:01"), accepted: vn("2026-11-16", "15:08"), attempt: vn("2026-11-16", "15:20"), connected: vn("2026-11-16", "15:20"), qual: { problem: "Đội kinh doanh chưa biết dùng AI tìm khách", decision_role: "decision_maker", company_size: "50-200", scope: "25 nhân viên kinh doanh", timing: "Tháng 12/2026", budget: "unknown" }, eng: { replied: true }, utm: G, campaign: CMP.aiB2b, rule: RR.b2b, next: ["Gửi đề xuất nội dung workshop", vn("2026-11-23", "14:00")] },
  { n: 137, kind: "b2c", name: "Ninh Văn Sang", email: "vansang@mail.example", phone: "0936 100 137", region: "Hà Nội", source: "event", system: "event_checkin", ext: "ev-2111-090", received: vn("2026-11-21", "16:30"), need: "Học AI cho cửa hàng điện thoại", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "verifying", assigned: vn("2026-11-21", "16:31"), accepted: vn("2026-11-21", "16:40"), attempt: vn("2026-11-21", "16:55"), connected: vn("2026-11-21", "16:55"), qual: { goal: "Quản lý cửa hàng" }, eng: { event_attended: true }, campaign: CMP.event, rule: RR.b2c, next: ["Gửi lịch khai giảng", vn("2026-11-24", "09:00")] },
  { n: 138, kind: "b2b", name: "Từ Minh Đức", org: "Công ty Đức Minh Tech", title: "Giám đốc công nghệ", email: "duc.tu@ducminh.example", phone: "0936 100 138", region: "Hà Nội", source: "event", system: "event_checkin", ext: "ev-2111-101", received: vn("2026-11-21", "17:05"), need: "Triển khai AI Agent chăm sóc khách", product: PRD.aiAgent, team: TEAM.b2b, owner: "tuan", status: "assigned", assigned: vn("2026-11-21", "17:06"), qual: { decision_role: "decision_maker", company_size: "50-200" }, eng: { event_attended: true }, campaign: CMP.event, rule: RR.b2b },
  { n: 139, kind: "b2c", name: "Lò Văn Phúc", email: "vanphuc@mail.example", phone: "0936 100 139", region: "Hà Nội", source: "event", system: "event_checkin", ext: "ev-2111-115", received: vn("2026-11-21", "17:20"), need: "Học 10X Sales để chốt sale tốt hơn", product: PRD.tenX, team: TEAM.b2c, owner: "duc", status: "qualified", assigned: vn("2026-11-23", "08:30"), accepted: vn("2026-11-23", "08:32"), attempt: vn("2026-11-23", "08:45"), connected: vn("2026-11-23", "08:45"), qual: { goal: "Chốt sale tốt hơn", fit: "Phù hợp", schedule: "Cuối tuần" }, eng: { event_attended: true, replied: true }, campaign: CMP.event, rule: RR.b2c, next: ["Gửi đề xuất học phí và lịch học", vn("2026-11-23", "11:00")], transfer: ["lan", vn("2026-11-21", "17:21"), "Ngọc Lan nghỉ phép 23/11-27/11, chuyển để kịp liên hệ đầu", "hoa"] },
  { n: 140, kind: "b2c", name: "Lê Quang Huy", email: "quanghuy.le@mail.example", phone: "0936 100 140", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261018-22", received: vn("2026-10-18", "20:00"), need: "Học AI cho kinh doanh nội thất", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "nurturing", assigned: vn("2026-10-18", "20:01"), accepted: vn("2026-10-19", "08:40"), attempt: vn("2026-10-19", "08:55"), connected: vn("2026-10-19", "08:55"), utm: FB10, campaign: CMP.fbCourse, rule: RR.b2c, reason: "Hẹn sau khi hoàn thiện cửa hàng mới", next: ["Gọi lại sau khai trương", vn("2026-11-30", "10:00")] },
  { n: 141, kind: "b2c", name: "Lê Quang Huy", email: "quanghuy.le@mail.example", phone: "0937 200 141", region: "Hà Nội", source: "event", system: "event_checkin", ext: "ev-2111-122", received: vn("2026-11-21", "16:45"), need: "Học AI cho cửa hàng nội thất", product: PRD.aiOwner, team: TEAM.b2c, owner: "duc", status: "verifying", assigned: vn("2026-11-21", "16:46"), accepted: vn("2026-11-21", "16:55"), attempt: vn("2026-11-21", "17:05"), eng: { event_attended: true }, campaign: CMP.event, rule: RR.b2c, next: ["Gọi xác minh nhu cầu", vn("2026-11-23", "10:00")] },
  { n: 142, kind: "b2b", name: "Đàm Thị Yến", org: "Công ty Yến Sào Khánh An", title: "Trưởng phòng Nhân sự", email: "yen.dam@khanhan.example", phone: "0936 100 142", region: "TP.HCM", source: "form", system: "website_form", ext: "wf-20261122-30", received: vn("2026-11-22", "22:10"), need: "Coaching AI cho đội nhân sự", product: PRD.coachingAi, team: TEAM.b2b, owner: "tuan", status: "verifying", assigned: vn("2026-11-22", "22:11"), accepted: vn("2026-11-23", "08:41"), attempt: vn("2026-11-23", "08:58"), qual: { decision_role: "influencer", company_size: "unknown" }, utm: G, campaign: CMP.aiB2b, rule: RR.b2b, next: ["Gọi lại sau 14:00 theo hẹn", vn("2026-11-23", "14:00")] },
  { n: 143, kind: "b2c", name: "Kim Thị Duyên", email: "duyen.kim@mail.example", phone: "0936 100 143", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261123-05", received: vn("2026-11-23", "09:25"), need: "Khoá AI cho chủ doanh nghiệp nhỏ", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "assigned", assigned: vn("2026-11-23", "09:26"), utm: FB, campaign: CMP.fbCourse, rule: RR.b2c },
  { n: 144, kind: "b2c", name: "Hà Văn Toàn", email: "vantoan@mail.example", phone: "0936 100 144", region: "TP.HCM", source: "form", system: "website_form", ext: "wf-20261123-06", received: vn("2026-11-23", "09:27"), need: "Học 10X Sales cho đội bán hàng", product: PRD.tenX, team: TEAM.b2c, owner: "duc", status: "assigned", assigned: vn("2026-11-23", "09:28"), utm: FB, campaign: CMP.fbCourse, rule: RR.b2c },
  { n: 145, kind: "b2b", name: "Phương Thị Hạnh", org: "Công ty Hạnh Phúc Media", title: "Giám đốc", email: "hanh.phuong@hanhphuc.example", phone: "0936 100 145", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261123-02", received: vn("2026-11-23", "08:55"), need: "Gói thành viên cộng đồng doanh nhân cho ban giám đốc", product: PRD.community, team: TEAM.b2b, status: "new", queue: "Không có nhân viên đủ điều kiện nhận: đội Sales doanh nghiệp chưa có người được xác nhận năng lực sản phẩm cộng đồng. Chờ trưởng nhóm chia tay.", duty: "hung", rule: RR.b2b },
  { n: 146, kind: "b2c", name: "Khách để lại thông tin qua quảng cáo Facebook", phone: "09123", source: "connector", system: "fb_lead_ads", ext: "fbl-20261122-44", received: vn("2026-11-22", "19:00"), need: "Hỏi học phí khoá AI", status: "needs_info", utm: FB, campaign: CMP.fbCourse, queue: "Thiếu phương thức liên hệ hợp lệ: số điện thoại sai định dạng, chưa có email. Chờ bổ sung, chưa chia cho sales." },
  { n: 147, kind: "b2b", name: "Văn Thị Kiều", org: "Công ty Kiều Gia Furniture", title: "Giám đốc", email: "kieu.van@kieugia.example", phone: "0936 100 147", region: "Hà Nội", source: "referral", system: "manual", received: vn("2026-11-17", "10:30"), need: "Coaching AI cho đội bán hàng showroom", product: PRD.coachingAi, team: TEAM.b2b, owner: "minhanh", status: "verifying", assigned: vn("2026-11-17", "10:31"), accepted: vn("2026-11-17", "10:31"), attempt: vn("2026-11-17", "10:45"), connected: vn("2026-11-17", "10:45"), qual: { problem: "Đội showroom tư vấn chưa đồng đều", decision_role: "decision_maker", company_size: "10-50", scope: "unknown", timing: "unknown", budget: "unknown" }, eng: { replied: true }, creator: "minhanh", next: ["Hẹn khảo sát showroom", vn("2026-11-26", "15:00")] },
  { n: 148, kind: "b2c", name: "Đỗ Hải Yến", email: "haiyen.do@mail.example", phone: "0936 100 148", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261119-08", received: vn("2026-11-19", "11:00"), need: "Gia hạn cộng đồng doanh nhân", product: PRD.community, team: TEAM.b2c, owner: "lan", status: "qualified", assigned: vn("2026-11-19", "11:01"), accepted: vn("2026-11-19", "11:10"), attempt: vn("2026-11-19", "11:20"), connected: vn("2026-11-19", "11:20"), qual: { goal: "Tiếp tục sinh hoạt cộng đồng", fit: "Phù hợp", schedule: "Theo lịch cộng đồng" }, eng: { replied: true }, rule: RR.b2cCommunity, next: ["Gửi đề xuất gia hạn", vn("2026-11-24", "10:00")] },
  { n: 149, kind: "b2c", name: "Bạch Văn Long", email: "vanlong.bach@mail.example", phone: "0936 100 149", region: "TP.HCM", source: "connector", system: "zalo_form", ext: "zl-20261120-12", received: vn("2026-11-20", "15:15"), need: "Học AI cho nhóm bạn kinh doanh", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "unreachable", assigned: vn("2026-11-20", "15:16"), accepted: vn("2026-11-20", "15:20"), attempt: vn("2026-11-20", "15:35"), rule: RR.b2c, reason: "Số Zalo không phản hồi sau 3 lần" },
  { n: 150, kind: "b2b", name: "Hồ Thanh Tùng", org: "Công ty Tùng Lâm Logistics", title: "Thực tập sinh", email: "tung.ho@tunglam.example", phone: "0936 100 150", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261002-01", received: vn("2026-10-02", "09:20"), need: "Tìm hiểu chung về AI", team: TEAM.b2b, owner: "minhanh", status: "unqualified", assigned: vn("2026-10-02", "09:21"), accepted: vn("2026-10-02", "09:30"), attempt: vn("2026-10-02", "09:45"), connected: vn("2026-10-02", "09:45"), qual: { decision_role: "user", company_size: "unknown" }, utm: SEO, campaign: CMP.seo, rule: RR.b2b, reason: "Người liên hệ làm khảo sát cho bài tập, không có nhu cầu mua" }
];

const leadId = (n: number) => `lead_g1_${n}`;

/** Các dòng CSV của batch sự kiện 21/11 (đã xem trước, chưa ghi): có dòng hợp lệ, dòng lỗi, dòng nghi trùng. */
const NOV_ROWS: { name: string; email?: string; phone?: string; need?: string; product?: string }[] = [
  { name: "Phùng Thị Mai Anh", email: "maianh.phung@mail.example", phone: "0938 300 001", need: "Học AI cho shop thời trang", product: "AI-CDN" },
  { name: "Trần Đức Thắng", phone: "0938 300 002", need: "Khoá 10X Sales", product: "10X-SALES" },
  { name: "Lý Thị Hoa", email: "lyhoa@mail", need: "Học AI cho cửa hàng hoa" },
  { name: "Nguyễn Thị Hạnh", phone: "0912 345 107", need: "Học AI để quản lý cửa hàng", product: "AI-CDN" },
  { name: "Vũ Thành Nam", email: "thanhnam@mail.example", phone: "0938 300 005", need: "Khoá AI cho chủ doanh nghiệp", product: "AI-CDN" },
  { name: "=HYPERLINK(\"http://x.example\",\"Bam vao day\")", phone: "0938 300 006", need: "Đăng ký" },
  { name: "Mai Văn Hùng", phone: "12345", need: "Học 10X Sales" },
  { name: "Lê Quang Huy", email: "quanghuy.le@mail.example", need: "Học AI cho cửa hàng nội thất", product: "AI-CDN" },
  { name: "Đinh Thu Trang", email: "thutrang.dinh@mail.example", phone: "0938 300 009", need: "Gia hạn cộng đồng", product: "CD-12T" },
  { name: "Hồ Minh Khoa", phone: "0938 300 002", need: "Khoá 10X Sales", product: "10X-SALES" }
];

export function tables(_world: Record<string, Row[]>): Record<string, Row[]> {
  const rs = { version: 1, fit_max: 60, engagement_max: 40, rules: DEFAULT_SCORE_RULES };
  const leads: Row[] = [];
  const lead_events: Row[] = [];
  const lead_owner_history: Row[] = [];
  const touchpoints: Row[] = [];
  for (const l of SPECS) {
    const id = leadId(l.n);
    const ph = normalizePhone(l.phone);
    const em = normalizeEmail(l.email);
    const base = { kind: l.kind, source: l.source, product_interest: l.product ?? null, need: l.need ?? null, region: l.region ?? null, qualification: l.qual ?? {}, engagement: l.eng ?? {} };
    const sc = l.status === "needs_info" ? null : scoreLead(leadFacts(base), rs, LEAD_FACT_LABELS);
    const acceptDue = l.assigned ? addBusinessMinutes(l.assigned, 15, CALENDAR) : null;
    const attemptDue = l.assigned ? addBusinessMinutes(l.assigned, 30, CALENDAR) : null;
    const utm = l.utm ?? {};
    const utmNorm = Object.fromEntries(Object.entries(utm).map(([k, v]) => [k, fold(v).replace(/\s+/g, "-")]));
    const creator = l.creator ? M(l.creator) : l.source === "manual" || l.source === "referral" ? M(l.owner ?? "hoa") : null;
    const touch = l.campaign ? { campaign_id: l.campaign, source: utm.utm_source ?? l.source, medium: utm.utm_medium ?? null, at: l.received } : null;
    leads.push({
      id, tenant_id: T, code: `LD-${l.n}`, kind: l.kind, full_name: l.name, org_name: l.org ?? null, title: l.title ?? null, email: em.ok ? l.email : null, email_norm: em.normalized, phone: ph.ok ? l.phone : null, phone_norm: ph.e164, phone_raw: l.phone ?? null,
      region: l.region ?? null, source: l.source, source_system: l.system, external_id: l.ext ?? null, raw_source_ref: l.ext ? `raw/${l.system}/${l.ext}` : null, captured_at: l.received, received_at: l.received, created_by: creator, import_batch_id: l.batch ?? null,
      need: l.need ?? null, product_interest: l.product ?? null, team_id: l.team ?? null, owner_id: l.owner ? M(l.owner) : null, status: l.status, status_reason: l.reason ?? null, queue_reason: l.queue ?? null, duty_member_id: l.duty ? M(l.duty) : null, routing_rule_id: l.rule ?? null,
      qualification: l.qual ?? {}, qualified_at: l.status === "qualified" ? (l.connected ?? l.accepted ?? null) : null, qualified_by: l.status === "qualified" && l.owner ? M(l.owner) : null,
      next_action: l.next?.[0] ?? null, next_action_due_at: l.next?.[1] ?? null,
      score: sc?.score ?? null, score_fit: sc?.fit ?? null, score_engagement: sc?.engagement ?? null, score_version: sc ? 1 : null, score_reasons: sc?.reasons ?? [], score_missing: sc?.missing ?? [], scored_at: sc ? l.received : null, engagement: l.eng ?? {},
      assigned_at: l.assigned ?? null, accept_due_at: acceptDue, accepted_at: l.accepted ?? null, first_attempt_due_at: attemptDue, first_attempt_at: l.attempt ?? null, first_connected_at: l.connected ?? null, sla_breached_at: null,
      converted_at: null, converted_by: null, converted_customer_id: null, converted_contact_id: null, converted_account_id: null, converted_opportunity_id: null, conversion_key: null,
      merged_into_id: null, is_test: false, utm, utm_norm: utmNorm, campaign_id: l.campaign ?? null, first_touch: touch, last_touch: touch,
      search_text: fold(`LD-${l.n} ${l.name} ${l.org ?? ""} ${l.email ?? ""} ${ph.e164 ?? ""} ${l.phone ?? ""}`),
      created_at: l.received, updated_at: l.accepted ?? l.assigned ?? l.received, version: l.transfer ? 3 : 1
    });
    const payloadExp = new Date(Date.parse(l.received) + 30 * 86_400_000).toISOString();
    lead_events.push({ id: `lev_g1_${l.n}`, tenant_id: T, lead_id: id, source_system: l.system, external_id: l.ext ?? null, outcome: l.status === "needs_info" ? "queued_needs_info" : "created", payload_ref: l.ext ? `raw/${l.system}/${l.ext}` : null, payload_redacted: { fields: ["name", "phone", "email", "need"], note: "Payload gốc lưu có thời hạn, đã lọc bí mật" }, payload_expires_at: payloadExp, received_at: l.received, correlation_id: `trc_fx_g1_${l.n}` });
    if (l.transfer) {
      const [from, at, reason, by] = l.transfer;
      lead_owner_history.push({ id: `loh_g1_${l.n}_1`, tenant_id: T, lead_id: id, kind: "routed", from_owner_id: null, to_owner_id: M(from), reason: "Chia theo quy tắc", rule_id: l.rule ?? null, changed_by: "system", changed_at: at });
      lead_owner_history.push({ id: `loh_g1_${l.n}_t`, tenant_id: T, lead_id: id, kind: "transferred", from_owner_id: M(from), to_owner_id: M(l.owner!), reason, rule_id: null, changed_by: M(by), changed_at: l.assigned! });
    } else if (l.owner && l.assigned) {
      lead_owner_history.push({ id: `loh_g1_${l.n}_1`, tenant_id: T, lead_id: id, kind: l.creator && l.source !== "csv" ? "assigned" : "routed", from_owner_id: null, to_owner_id: M(l.owner), reason: l.rule ? "Chia theo quy tắc" : "Người nhập tự nhận lead của mình", rule_id: l.rule ?? null, changed_by: l.rule ? "system" : M(l.owner), changed_at: l.assigned });
    }
    if (l.owner && l.accepted) lead_owner_history.push({ id: `loh_g1_${l.n}_2`, tenant_id: T, lead_id: id, kind: "accepted", from_owner_id: M(l.owner), to_owner_id: M(l.owner), reason: null, rule_id: null, changed_by: M(l.owner), changed_at: l.accepted });
    if (l.queue && l.status === "new") lead_owner_history.push({ id: `loh_g1_${l.n}_q`, tenant_id: T, lead_id: id, kind: "queued", from_owner_id: null, to_owner_id: null, reason: l.queue, rule_id: l.rule ?? null, changed_by: "system", changed_at: l.received });
    if (l.campaign) touchpoints.push({ id: `tp_g1_${l.n}`, tenant_id: T, lead_id: id, customer_id: null, campaign_id: l.campaign, kind: l.source === "event" ? "event_checkin" : "form_submit", utm, utm_norm: utmNorm, occurred_at: l.received, source_system: l.system });
  }
  // Form website gửi lại 2 lần cho LD-136 (mất phản hồi mạng): chỉ một lead, các lần sau ghi duplicate_event (AC01)
  for (const [i, min] of [[1, 1], [2, 3]] as const) {
    lead_events.push({ id: `lev_g1_136_dup${i}`, tenant_id: T, lead_id: leadId(136), source_system: "website_form", external_id: "wf-20261116-11", outcome: "duplicate_event", payload_ref: "raw/website_form/wf-20261116-11", payload_redacted: { note: "Form gửi lại cùng mã đăng ký; không tạo lead mới" }, payload_expires_at: new Date(Date.parse(vn("2026-11-16", "15:00")) + 30 * 86_400_000).toISOString(), received_at: new Date(Date.parse(vn("2026-11-16", "15:00")) + min * 60_000).toISOString(), correlation_id: `trc_fx_g1_136_dup${i}` });
  }

  // ---------------- Nhập CSV ----------------
  const octAt = vn("2026-10-29", "09:50");
  const octRows: Row[] = [
    { id: "imr_g1_oct_1", tenant_id: T, batch_id: BATCH_OCT, row_no: 1, data: { "Họ tên": "Khách hội thảo", "Email": "", "Điện thoại": "", "Nhu cầu": "Hỏi lịch học" }, normalized: { full_name: "Khách hội thảo", email: null, phone: null }, status: "error", errors: [{ field: "contact", message: "Thiếu phương thức liên hệ hợp lệ (điện thoại hoặc email)" }], duplicate_of: null, decision: "skip", lead_id: null },
    ...[128, 129, 130].map((n, i) => {
      const s = SPECS.find((x) => x.n === n)!;
      return { id: `imr_g1_oct_${i + 2}`, tenant_id: T, batch_id: BATCH_OCT, row_no: i + 2, data: { "Họ tên": s.name, "Email": s.email ?? "", "Điện thoại": s.phone ?? "", "Nhu cầu": s.need ?? "" }, normalized: { full_name: s.name, email: normalizeEmail(s.email).normalized, phone: normalizePhone(s.phone).e164, need: s.need ?? null, product_interest: s.product ?? null }, status: "committed", errors: [], duplicate_of: null, decision: "include", lead_id: leadId(n) };
    })
  ];
  const novAt = vn("2026-11-23", "08:20");
  const productBySku: Record<string, string> = { "AI-CDN": PRD.aiOwner, "10X-SALES": PRD.tenX, "CD-12T": PRD.community };
  const seenPhones = new Map<string, number>();
  const novRows: Row[] = NOV_ROWS.map((r, i) => {
    const rowNo = i + 1;
    const ph = normalizePhone(r.phone);
    const em = normalizeEmail(r.email);
    const errors: { field: string; message: string }[] = [];
    if (r.phone && !ph.ok) errors.push({ field: "phone", message: ph.error ?? "Số điện thoại không hợp lệ" });
    if (r.email && !em.ok) errors.push({ field: "email", message: em.error ?? "Email chưa đúng định dạng" });
    if (!ph.ok && !em.ok) errors.push({ field: "contact", message: "Thiếu phương thức liên hệ hợp lệ (điện thoại hoặc email)" });
    if (/^[=@]/.test(r.name) || /^[+-][^\d\s]/.test(r.name)) errors.push({ field: "full_name", message: "Ô bắt đầu bằng ký tự công thức (=, +, -, @): đã chặn để kiểm tra, không thực thi" });
    let duplicate: Row | null = null;
    if (!errors.length) {
      if (ph.e164 && seenPhones.has(ph.e164)) duplicate = { type: "row", row_no: seenPhones.get(ph.e164), match_on: "phone" };
      else if (ph.e164 === "+84912345107") duplicate = { type: "lead", ids: [LEAD.l107, LEAD.l108], match_on: "phone", shared_contact: true };
      else if (em.normalized === "quanghuy.le@mail.example") duplicate = { type: "lead", ids: [leadId(140), leadId(141)], match_on: "email" };
    }
    if (ph.e164 && !seenPhones.has(ph.e164)) seenPhones.set(ph.e164, rowNo);
    const status = errors.length ? "error" : duplicate ? "duplicate" : "valid";
    const data: Row = { "Họ tên": r.name, "Email": r.email ?? "", "Điện thoại": r.phone ?? "", "Nhu cầu": r.need ?? "", "Sản phẩm": r.product ?? "" };
    return {
      id: `imr_g1_2111_${rowNo}`, tenant_id: T, batch_id: BATCH_NOV, row_no: rowNo, data,
      normalized: { kind: "b2c", full_name: r.name, email: em.normalized, phone: ph.e164, phone_raw: r.phone ?? null, need: r.need ?? null, product_interest: r.product ? productBySku[r.product] ?? null : null, region: null },
      status, errors, duplicate_of: duplicate, decision: status === "valid" ? "include" : "skip", lead_id: null
    };
  });
  const content = ["Họ tên,Email,Điện thoại,Nhu cầu,Sản phẩm", ...NOV_ROWS.map((r) => [r.name, r.email ?? "", r.phone ?? "", r.need ?? "", r.product ?? ""].map((v) => (/[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(","))].join("\n");
  const import_batches: Row[] = [
    { id: BATCH_OCT, tenant_id: T, file_name: "lead_hoi_thao_thang10.csv", mime: "text/csv", size_bytes: 412, content_hash: sha("lead_hoi_thao_thang10.csv"), status: "committed", reject_reason: null, mapping: { "Họ tên": "full_name", "Email": "email", "Điện thoại": "phone", "Nhu cầu": "need" }, defaults: { kind: "b2c", team_id: TEAM.b2c, source: "csv", route: true }, total_rows: 4, valid_rows: 3, error_rows: 1, duplicate_rows: 0, committed_rows: 3, created_by: M("hoa"), created_at: octAt, committed_by: M("hoa"), committed_at: vn("2026-10-29", "10:00"), version: 2 },
    { id: BATCH_NOV, tenant_id: T, file_name: "lead_su_kien_2111.csv", mime: "text/csv", size_bytes: Buffer.byteLength(content, "utf8"), content_hash: sha(content), status: "previewed", reject_reason: null, mapping: { "Họ tên": "full_name", "Email": "email", "Điện thoại": "phone", "Nhu cầu": "need", "Sản phẩm": "product" }, defaults: { kind: "b2c", source: "csv", campaign_id: CMP.event, route: true }, total_rows: novRows.length, valid_rows: novRows.filter((r) => r.status === "valid").length, error_rows: novRows.filter((r) => r.status === "error").length, duplicate_rows: novRows.filter((r) => r.status === "duplicate").length, committed_rows: 0, created_by: M("nam"), created_at: novAt, committed_by: null, committed_at: null, version: 1 }
  ];

  // Gợi ý trùng theo email (cùng tên, cùng email, khác số điện thoại): chỉ gợi ý, hợp nhất cần quyền lead.merge
  const duplicate_candidates: Row[] = [
    { id: "dup_g1_140_141", tenant_id: T, object_type: "lead", a_id: leadId(140), b_id: leadId(141), match_on: "email", confidence: "high", shared_contact: false, status: "open", note: "Cùng tên và email, khác số điện thoại: nhiều khả năng cùng một người đăng ký hai lần", created_at: vn("2026-11-21", "16:45"), resolved_by: null, resolved_at: null }
  ];

  return { leads, lead_events, lead_owner_history, touchpoints, import_batches, import_rows: [...octRows, ...novRows], duplicate_candidates };
}

export const extraOrder: string[] = [];
