/**
 * Fixtures nhóm G3: công việc, dự án (dòng bổ sung), phê duyệt (đặc tả mục 9, 18; ảnh M17, M18, M19, M28, M36).
 * Dữ liệu giả định, không phải nhân sự hay số liệu thật. Mốc "hôm nay" là thứ Ba 24/11/2026 (giờ VN).
 * - Bảng dự án prj_tet2027 đủ cột: Đã giao 4, Đang làm 3, Bị chặn 2, Chờ nghiệm thu 2, Hoàn thành 6.
 * - TASK.absOutline: đề cương ABS, Minh Anh làm, Hoàng Nam giao + nghiệm thu, đang làm 60%, hạn 11:00 hôm nay.
 * - Có việc đổi hạn (giữ hạn gốc), việc có/không ước lượng giờ (G6 tính tải), việc nghiệm thu đúng/trễ hạn gốc trong tháng 11 (G6 tính tỷ lệ đúng hạn).
 * - Phê duyệt theo APPROVAL (ids.ts) kèm phiên bản, quyết định và tệp fil_g3_*.
 */
import { APPROVAL, C, D, M, MSG, P, T, TASK } from "../ids";
import { at, searchText, sha, vn, type Row } from "../util";

export const extraOrder: string[] = [];

type Status = "draft" | "assigned" | "declined" | "accepted" | "in_progress" | "blocked" | "review" | "done" | "cancelled";
type When = [string, string];

interface TaskSpec {
  id?: string;
  num: number;
  project: string;
  title: string;
  desc?: string;
  assignee: string | null;
  creator: string;
  reviewer?: string;
  collab?: string[];
  status: Status;
  priority?: "low" | "medium" | "high" | "urgent";
  requiresReview?: boolean;
  due: When | null;
  originalDue?: When;
  dueChange?: { at: When; by: string; reason: string };
  progress?: number;
  est?: number | null;
  criteria?: string[];
  checklist?: [string, boolean][];
  tags?: string[];
  created: When;
  accepted?: When;
  started?: When;
  submitted?: When;
  completed?: When;
  cancelled?: { at: When; reason: string };
  blocked?: { reason: string; helper: string; eta: string; at: When };
  decline?: { reason: string; at: When };
  source?: { msg: string; conv: string };
  evidence?: { file: string; at: When; note?: string }[];
  comments?: { by: string; at: When; body: string }[];
  progressNote?: { at: When; note: string };
}

const PREFIX: Record<string, string> = { [P.tet]: "CT", [P.abs]: "ABS", [P.mktQ4]: "MK", [P.daoTao]: "DT" };

const w = (d: string, t = "09:00"): When => [d, t];
const iso = (x: When) => vn(x[0], x[1]);

/** Việc minh hoạ (khoảng 40). */
const TASKS: TaskSpec[] = [
  // ---------------------------------------------------------------- Dự án Chiến dịch Tết 2027 (CT)
  // Hoàn thành (6): đúng/trễ hạn gốc trong tháng 11
  {
    num: 110, project: P.tet, title: "Brief chiến dịch Tết 2027", desc: "Soạn brief tổng thể chiến dịch Tết 2027: mục tiêu, khách hàng mục tiêu, thông điệp chủ đạo, kênh và ngân sách sơ bộ.",
    assignee: "minhanh", creator: "nam", status: "done", priority: "high", due: w("2026-11-05", "17:00"), progress: 100, est: 12,
    created: w("2026-11-02", "08:45"), completed: w("2026-11-04", "16:20"), submitted: w("2026-11-04", "11:00"),
    criteria: ["Đủ mục tiêu, khách hàng mục tiêu, thông điệp, kênh, ngân sách sơ bộ", "Được Trưởng phòng Marketing duyệt"],
    evidence: [{ file: "fil_g3_brief_tet", at: w("2026-11-04", "10:55") }], tags: ["Tết 2027", "Brief"]
  },
  {
    num: 111, project: P.tet, title: "Phân tích insight khách hàng", assignee: "hieu", creator: "nam", status: "done", due: w("2026-11-08", "17:00"), progress: 100, est: 10,
    created: w("2026-11-02", "09:00"), submitted: w("2026-11-08", "10:30"), completed: w("2026-11-08", "15:00"), criteria: ["Có ít nhất 5 insight kèm số liệu khảo sát"], tags: ["Nghiên cứu"]
  },
  {
    num: 112, project: P.tet, title: "Đề xuất thông điệp truyền thông", assignee: "thuha", creator: "nam", status: "done", due: w("2026-11-14", "17:00"), originalDue: w("2026-11-10", "17:00"),
    dueChange: { at: w("2026-11-09", "10:00"), by: "nam", reason: "Bổ sung khảo sát nhanh 30 khách hàng trước khi chốt thông điệp" },
    progress: 100, est: 8, created: w("2026-11-03", "09:00"), submitted: w("2026-11-12", "09:30"), completed: w("2026-11-12", "11:00"), criteria: ["3 phương án thông điệp, mỗi phương án có lý do chọn"], tags: ["Thông điệp"]
  },
  {
    num: 113, project: P.tet, title: "Moodboard key visual", assignee: "quocvu", creator: "nam", status: "done", due: w("2026-11-15", "17:00"), progress: 100, est: 6,
    created: w("2026-11-05", "09:00"), submitted: w("2026-11-16", "09:00"), completed: w("2026-11-16", "10:30"), criteria: ["2 hướng moodboard theo bộ nhận diện"], tags: ["Thiết kế"]
  },
  {
    num: 114, project: P.tet, title: "Kế hoạch ngân sách sơ bộ", assignee: "minhanh", creator: "nam", status: "done", priority: "high", due: w("2026-11-18", "17:00"), progress: 100, est: 8,
    created: w("2026-11-06", "09:00"), submitted: w("2026-11-18", "14:00"), completed: w("2026-11-18", "16:00"), criteria: ["Ngân sách theo kênh và theo tháng"], tags: ["Ngân sách"]
  },
  {
    num: 117, project: P.tet, title: "Danh sách kênh truyền thông ưu tiên", assignee: "khanhlinh", creator: "nam", status: "done", due: w("2026-11-20", "17:00"), progress: 100, est: 4,
    created: w("2026-11-10", "09:00"), submitted: w("2026-11-19", "15:00"), completed: w("2026-11-19", "17:30"), criteria: ["Xếp hạng kênh theo chi phí trên mỗi khách tiềm năng"], tags: ["Kênh"]
  },
  // Chờ nghiệm thu (2)
  {
    num: 115, project: P.tet, title: "Bản nháp TVC (30 giây)", assignee: "tuan", creator: "nam", status: "review", due: w("2026-11-25", "17:00"), progress: 100, est: 20,
    created: w("2026-11-09", "09:00"), submitted: w("2026-11-21", "16:00"), criteria: ["Đúng thời lượng 30 giây", "Có phụ đề và logo theo bộ nhận diện"],
    evidence: [{ file: "fil_g3_tvc_script", at: w("2026-11-21", "15:50") }], tags: ["TVC"]
  },
  {
    num: 116, project: P.tet, title: "Bộ ảnh campaign đợt 1", assignee: "quocvu", creator: "nam", status: "review", due: w("2026-11-22", "17:00"), progress: 100, est: 12,
    created: w("2026-11-12", "09:00"), submitted: w("2026-11-22", "15:00"), criteria: ["12 ảnh đủ 3 tỷ lệ 1:1, 4:5, 9:16"], evidence: [{ file: "fil_g3_campaign_photo", at: w("2026-11-22", "14:50") }], tags: ["Thiết kế"]
  },
  // Bị chặn (2)
  {
    id: TASK.mediaBudget, num: 118, project: P.tet, title: "Chờ duyệt ngân sách truyền thông", desc: "Chốt ngân sách truyền thông đa kênh cho giai đoạn cao điểm Tết; cần phê duyệt trước khi đặt lịch quảng cáo.",
    assignee: "khanhlinh", creator: "nam", status: "blocked", priority: "high", due: w("2026-11-28", "17:00"), progress: 30, est: 6,
    created: w("2026-11-16", "09:00"), accepted: w("2026-11-16", "09:30"), started: w("2026-11-16", "10:00"),
    blocked: { reason: "Thiếu phê duyệt ngân sách truyền thông từ Giám đốc", helper: "trung", eta: "2026-11-27", at: w("2026-11-20", "11:00") },
    criteria: ["Ngân sách được Giám đốc phê duyệt", "Lịch đặt quảng cáo theo tuần"], tags: ["Ngân sách"]
  },
  {
    num: 121, project: P.tet, title: "Xác nhận lịch quay TVC", assignee: "tuan", creator: "nam", collab: ["khoa"], status: "blocked", due: w("2026-11-27", "17:00"), progress: 20, est: 3,
    created: w("2026-11-17", "09:00"), accepted: w("2026-11-17", "10:00"), started: w("2026-11-18", "09:00"),
    blocked: { reason: "Chờ đối tác phản hồi lịch quay", helper: "khoa", eta: "2026-11-26", at: w("2026-11-21", "15:00") },
    criteria: ["Lịch quay được đối tác xác nhận bằng văn bản"], tags: ["TVC"]
  },
  // Đang làm (3)
  {
    num: 120, project: P.tet, title: "Hoàn thiện đề cương kịch bản TVC", desc: "Hoàn thiện đề cương kịch bản TVC Tết: ý tưởng, phân cảnh, lời thoại chính và nhạc nền tham khảo.",
    assignee: "thuha", creator: "nam", collab: ["tuan"], status: "in_progress", priority: "high", due: w("2026-11-26", "17:00"), progress: 60, est: 16,
    created: w("2026-11-14", "09:00"), accepted: w("2026-11-14", "09:20"), started: w("2026-11-14", "10:00"), progressNote: { at: w("2026-11-23", "16:30"), note: "Xong phân cảnh 1-4, đang viết lời thoại" },
    criteria: ["Đủ phân cảnh và lời thoại chính", "Được đối tác sản xuất xác nhận khả thi"], checklist: [["Ý tưởng chủ đạo", true], ["Phân cảnh", true], ["Lời thoại", false]],
    comments: [{ by: "tuan", at: w("2026-11-23", "17:10"), body: "Phân cảnh 3 cần thêm cảnh gia đình quây quần, mình bổ sung góc máy sau nhé." }], tags: ["TVC"]
  },
  {
    num: 124, project: P.tet, title: "Thiết kế key visual chiến dịch", assignee: "quocvu", creator: "nam", status: "in_progress", priority: "high", due: w("2026-11-27", "17:00"), originalDue: w("2026-11-25", "17:00"),
    dueChange: { at: w("2026-11-22", "09:15"), by: "nam", reason: "Chờ phản hồi brief điều chỉnh từ phòng Kinh doanh" },
    progress: 70, est: 24, created: w("2026-11-16", "09:00"), accepted: w("2026-11-16", "09:15"), started: w("2026-11-16", "10:00"),
    criteria: ["Key visual chính và 3 biến thể kênh", "Đúng bộ nhận diện"], tags: ["Thiết kế"]
  },
  {
    num: 126, project: P.tet, title: "Viết nội dung landing page Tết", desc: "Viết nội dung landing page chiến dịch Tết 2027: tiêu đề, lợi ích, câu chuyện học viên, lời kêu gọi đăng ký.",
    assignee: "minhanh", creator: "nam", status: "in_progress", due: w("2026-11-28", "17:00"), progress: 40, est: 12,
    created: w("2026-11-18", "09:00"), accepted: w("2026-11-18", "09:30"), started: w("2026-11-19", "09:00"),
    criteria: ["Đủ 5 khối nội dung", "Có lời kêu gọi hành động rõ ràng"], checklist: [["Tiêu đề và lợi ích chính", true], ["Câu chuyện học viên", true], ["Lời kêu gọi đăng ký", false]],
    evidence: [{ file: "fil_g3_landing_draft", at: w("2026-11-23", "15:20") }], tags: ["Nội dung"]
  },
  // Đã giao (4)
  {
    num: 128, project: P.tet, title: "Lên kế hoạch nội dung chiến dịch", assignee: "khanhlinh", creator: "nam", status: "accepted", due: w("2026-11-24", "17:00"), est: 6,
    created: w("2026-11-20", "09:00"), accepted: w("2026-11-20", "10:00"), criteria: ["Lịch nội dung 4 tuần theo kênh"], tags: ["Nội dung"]
  },
  {
    num: 131, project: P.tet, title: "Chuẩn bị danh sách KOL/Influencer", assignee: "khanhlinh", creator: "nam", status: "assigned", due: w("2026-11-25", "17:00"), est: null,
    created: w("2026-11-21", "09:00"), criteria: ["Danh sách 10 KOL kèm lượt tiếp cận và báo giá"], tags: ["KOL"]
  },
  {
    num: 133, project: P.tet, title: "Làm việc với đối tác sản xuất TVC", assignee: "tuan", creator: "nam", collab: ["khoa"], status: "accepted", due: w("2026-11-27", "17:00"), est: 4,
    created: w("2026-11-21", "10:00"), accepted: w("2026-11-21", "11:00"), criteria: ["Biên bản thống nhất phạm vi và chi phí sản xuất"], tags: ["TVC"]
  },
  {
    id: TASK.briefReview, num: 134, project: P.tet, title: "Rà soát nội dung brief với team", desc: "Rà soát lại brief chiến dịch với team nội dung, thống nhất các điểm cần chỉnh trước buổi họp triển khai thứ Năm.",
    assignee: "minhanh", creator: "nam", status: "assigned", due: w("2026-11-26", "17:00"), est: 2,
    created: w("2026-11-23", "16:00"), criteria: ["Danh sách điểm cần chỉnh được team xác nhận"], tags: ["Brief"]
  },

  // ---------------------------------------------------------------- Dự án ABS (không cho hoàn tất trực tiếp)
  {
    num: 9, project: P.abs, title: "Khảo sát nhu cầu triển khai ABS", assignee: "dt1", creator: "lananh", status: "done", due: w("2026-11-06", "17:00"), progress: 100, est: 8,
    created: w("2026-10-26", "09:00"), submitted: w("2026-11-06", "09:00"), completed: w("2026-11-06", "11:00"), criteria: ["Khảo sát đủ 6 phòng ban"], tags: ["ABS"]
  },
  {
    num: 11, project: P.abs, title: "Xây dựng khung năng lực ABS", assignee: "thuha", creator: "nam", status: "done", due: w("2026-11-13", "17:00"), progress: 100, est: 10,
    created: w("2026-11-02", "09:00"), submitted: w("2026-11-17", "08:30"), completed: w("2026-11-17", "10:00"), criteria: ["Khung năng lực 3 cấp độ"], tags: ["ABS"]
  },
  {
    id: TASK.absOutline, num: 14, project: P.abs, title: "Hoàn thiện đề cương ABS",
    desc: "Hoàn thiện đề cương (outline) ABS bao gồm: mục tiêu, phạm vi dự án, kế hoạch triển khai, nguồn lực và mốc thời gian chi tiết, gửi để team Marketing rà soát trước khi phê duyệt.",
    assignee: "minhanh", creator: "nam", reviewer: "nam", status: "in_progress", priority: "high", due: w("2026-11-24", "11:00"), progress: 60, est: 16,
    created: w("2026-11-19", "09:00"), accepted: w("2026-11-19", "09:20"), started: w("2026-11-19", "10:00"),
    progressNote: { at: w("2026-11-20", "14:32"), note: "Đã xong mục tiêu, phạm vi và kế hoạch triển khai; còn rà soát lần cuối" },
    criteria: ["Đề cương đầy đủ các phần: mục tiêu, phạm vi, kế hoạch, nguồn lực, mốc thời gian", "Nội dung rõ ràng, logic, bám sát mục tiêu dự án", "Được trưởng nhóm Marketing xác nhận"],
    checklist: [["Xác định mục tiêu và phạm vi dự án", true], ["Xây dựng cấu trúc đề cương", true], ["Bổ sung kế hoạch triển khai & mốc thời gian", true], ["Rà soát và chỉnh sửa lần cuối", false]],
    evidence: [{ file: "fil_g3_de_cuong_v12", at: w("2026-11-20", "14:32") }],
    comments: [{ by: "thuha", at: w("2026-11-20", "11:10"), body: "Đề cương đã đủ các mục chính, anh/chị bổ sung thêm phần rủi ro nhé." }],
    source: { msg: MSG.absRequest, conv: C.dmNamMinhAnh }, tags: ["ABS", "Tài liệu"]
  },
  {
    num: 15, project: P.abs, title: "Soạn tài liệu hướng dẫn sử dụng ABS", assignee: "thuha", creator: "nam", status: "accepted", due: w("2026-12-02", "17:00"), est: 12,
    created: w("2026-11-20", "09:00"), accepted: w("2026-11-20", "11:00"), criteria: ["Hướng dẫn có ảnh minh hoạ từng bước"], tags: ["ABS"]
  },
  {
    num: 16, project: P.abs, title: "Cấu hình môi trường ABS bản thử", assignee: "huy", creator: "lananh", status: "in_progress", due: w("2026-11-30", "17:00"), progress: 50, est: 20,
    created: w("2026-11-17", "09:00"), accepted: w("2026-11-17", "09:30"), started: w("2026-11-17", "10:00"), criteria: ["Môi trường thử chạy được với 20 tài khoản"], tags: ["ABS", "Hệ thống"]
  },
  {
    num: 17, project: P.abs, title: "Lịch đào tạo ABS cho phòng Kinh doanh", assignee: "dt1", creator: "lananh", status: "assigned", due: w("2026-12-04", "17:00"), est: null,
    created: w("2026-11-23", "10:00"), criteria: ["Lịch 2 buổi được phòng Kinh doanh xác nhận"], tags: ["ABS", "Đào tạo"]
  },

  // ---------------------------------------------------------------- Marketing Q4/2026 (MK)
  {
    id: TASK.tetRollout, num: 31, project: P.mktQ4, title: "Triển khai chiến dịch Tết 2027", desc: "Điều phối triển khai chiến dịch Tết 2027 trên các kênh: nội dung, quảng cáo, sự kiện và đo lường.",
    assignee: "minhanh", creator: "nam", status: "in_progress", priority: "high", due: w("2027-01-31", "17:00"), progress: 50, est: null,
    created: w("2026-11-10", "09:00"), accepted: w("2026-11-10", "09:30"), started: w("2026-11-10", "10:00"),
    criteria: ["Đủ 6 đầu việc triển khai", "Báo cáo kết quả theo tuần"],
    checklist: [["Chốt brief và thông điệp", true], ["Lịch nội dung theo kênh", true], ["Key visual và bộ ảnh", true], ["Landing page", false], ["Quảng cáo đa kênh", false], ["Sự kiện ra mắt", false]],
    tags: ["Tết 2027"]
  },
  {
    num: 33, project: P.mktQ4, title: "Tối ưu SEO trang khoá học", assignee: "duclong", creator: "nam", collab: ["hieu"], status: "in_progress", due: w("2026-12-05", "17:00"), progress: 20, est: 10,
    created: w("2026-11-18", "09:00"), accepted: w("2026-11-18", "09:30"), started: w("2026-11-19", "09:00"), criteria: ["10 trang khoá học đạt điểm kiểm tra SEO trên 80"], tags: ["SEO"]
  },
  {
    num: 34, project: P.mktQ4, title: "Dựng video giới thiệu khoá AI", assignee: "tuan", creator: "nam", status: "cancelled", due: w("2026-11-20", "17:00"), est: 8,
    created: w("2026-11-05", "09:00"), accepted: w("2026-11-05", "10:00"), cancelled: { at: w("2026-11-12", "09:00"), reason: "Gộp vào kế hoạch video của chiến dịch Tết" }, criteria: ["Video 60 giây"], tags: ["Video"]
  },
  {
    id: TASK.landingUpdate, num: 35, project: P.mktQ4, title: "Cập nhật nội dung landing page", assignee: "minhanh", creator: "nam", status: "in_progress", due: w("2026-11-22", "17:00"), progress: 30, est: 6,
    created: w("2026-11-16", "09:00"), accepted: w("2026-11-16", "09:30"), started: w("2026-11-17", "09:00"), criteria: ["Cập nhật giá và lịch khai giảng mới"], tags: ["Nội dung"]
  },
  {
    num: 36, project: P.mktQ4, title: "Điều chỉnh ngân sách quảng cáo tháng 11", assignee: "minhanh", creator: "nam", status: "accepted", due: w("2026-11-21", "17:00"), est: 4,
    created: w("2026-11-17", "09:00"), accepted: w("2026-11-17", "10:00"), criteria: ["Bảng phân bổ mới theo kênh"], tags: ["Ngân sách"]
  },
  {
    num: 37, project: P.mktQ4, title: "Báo cáo hiệu quả quảng cáo tháng 10", assignee: "khanhlinh", creator: "nam", status: "done", due: w("2026-11-02", "17:00"), progress: 100, est: 4,
    created: w("2026-10-28", "09:00"), submitted: w("2026-11-03", "08:30"), completed: w("2026-11-03", "09:00"), criteria: ["Báo cáo theo kênh có chi phí trên mỗi khách tiềm năng"], tags: ["Báo cáo"]
  },
  {
    id: TASK.slidePrep, num: 38, project: P.mktQ4, title: "Chuẩn bị slide họp dự án Marketing", assignee: "minhanh", creator: "nam", status: "accepted", requiresReview: false, due: w("2026-11-24", "14:00"), est: 2,
    created: w("2026-11-23", "09:00"), accepted: w("2026-11-23", "09:30"), criteria: ["Slide tiến độ 4 dự án"], checklist: [["Số liệu tiến độ", true], ["Vướng mắc cần quyết định", false], ["Kế hoạch tuần tới", false]], tags: ["Họp"]
  },
  {
    num: 39, project: P.mktQ4, title: "Cập nhật KPI tháng 11/2026", assignee: "minhanh", creator: "nam", status: "accepted", requiresReview: false, due: w("2026-11-25", "17:00"), est: 3,
    created: w("2026-11-20", "09:00"), accepted: w("2026-11-20", "09:20"), criteria: ["Số liệu KPI có nguồn"], tags: ["KPI"]
  },
  {
    num: 40, project: P.mktQ4, title: "Chuẩn bị báo cáo tuần", assignee: "minhanh", creator: "nam", status: "assigned", requiresReview: false, due: w("2026-11-27", "17:00"), est: 3,
    created: w("2026-11-23", "08:30"), criteria: ["Báo cáo theo mẫu tuần của phòng"], tags: ["Báo cáo"]
  },
  {
    num: 41, project: P.mktQ4, title: "Lên lịch đăng bài mạng xã hội tuần 49", assignee: "quynh", creator: "minhanh", status: "in_progress", due: w("2026-11-26", "17:00"), progress: 40, est: 4,
    created: w("2026-11-20", "14:00"), accepted: w("2026-11-20", "14:30"), started: w("2026-11-21", "09:00"), criteria: ["Lịch 14 bài cho 3 kênh"], tags: ["Mạng xã hội"]
  },
  {
    num: 42, project: P.mktQ4, title: "Soạn email chăm sóc học viên tháng 12", assignee: "phuongthao", creator: "minhanh", status: "accepted", due: w("2026-11-30", "17:00"), est: 6,
    created: w("2026-11-21", "10:00"), accepted: w("2026-11-21", "11:00"), criteria: ["3 email theo hành trình học viên"], tags: ["Email"]
  },
  {
    num: 43, project: P.mktQ4, title: "Tổng hợp bình luận nổi bật trên fanpage", assignee: "yen", creator: "minhanh", status: "review", due: w("2026-11-25", "17:00"), progress: 100, est: 3,
    created: w("2026-11-19", "09:00"), accepted: w("2026-11-19", "09:30"), started: w("2026-11-19", "10:00"), submitted: w("2026-11-23", "16:45"), criteria: ["20 bình luận tiêu biểu có phân loại"], tags: ["Mạng xã hội"]
  },
  {
    num: 44, project: P.mktQ4, title: "Biên tập bài PR ra mắt khoá học", assignee: "thuha", creator: "minhanh", status: "declined", due: w("2026-11-28", "17:00"), est: 4,
    created: w("2026-11-22", "09:00"), decline: { reason: "Tuần này em đang tập trung kịch bản TVC, nhờ chị chuyển cho bạn khác giúp em", at: w("2026-11-22", "10:15") }, criteria: ["Bài PR 800 chữ đã biên tập"], tags: ["PR"]
  },
  {
    num: 45, project: P.mktQ4, title: "Kế hoạch nội dung tháng 1/2027", assignee: null, creator: "nam", status: "draft", due: null, est: null, created: w("2026-11-23", "17:30"), criteria: [], tags: ["Nội dung"]
  },

  // ---------------------------------------------------------------- Đào tạo nội bộ AI (DT)
  {
    num: 4, project: P.daoTao, title: "Gửi khảo sát nhu cầu đào tạo AI", assignee: "baongoc", creator: "lananh", status: "done", due: w("2026-11-10", "17:00"), progress: 100, est: 2,
    created: w("2026-11-03", "09:00"), submitted: w("2026-11-09", "15:00"), completed: w("2026-11-09", "17:00"), criteria: ["Tỷ lệ phản hồi trên 70%"], tags: ["Đào tạo"]
  },
  {
    num: 5, project: P.daoTao, title: "Soạn học phần 1: AI trong công việc hằng ngày", assignee: "dt1", creator: "lananh", status: "in_progress", due: w("2026-11-30", "17:00"), progress: 55, est: 16,
    created: w("2026-11-10", "09:00"), accepted: w("2026-11-10", "09:30"), started: w("2026-11-11", "09:00"), criteria: ["Giáo trình, bài tập và câu hỏi kiểm tra"], tags: ["Đào tạo"]
  },
  {
    num: 6, project: P.daoTao, title: "Chuẩn bị phòng học và thiết bị", assignee: "dt2", creator: "lananh", status: "accepted", requiresReview: false, due: w("2026-12-01", "17:00"), est: 4,
    created: w("2026-11-20", "09:00"), accepted: w("2026-11-20", "10:00"), criteria: ["Phòng 30 chỗ, máy chiếu, micro kiểm tra xong"], tags: ["Đào tạo"]
  }
];

/** Tệp minh hoạ của nhóm G3 (bằng chứng công việc, hồ sơ phê duyệt). */
const FILES: { id: string; owner: string; name: string; mime: string; size: number; kind: "pdf" | "image" | "none"; ctxType: "task" | "approval"; ctxId: string; at: When; text?: string; color?: string }[] = [
  { id: "fil_g3_de_cuong_v12", owner: "minhanh", name: "De_cuong_ABS_v1.2.pdf", mime: "application/pdf", size: 2_936_013, kind: "pdf", ctxType: "task", ctxId: TASK.absOutline, at: w("2026-11-20", "14:32"), text: "Đề cương ABS v1.2: mục tiêu, phạm vi, kế hoạch triển khai, nguồn lực, mốc thời gian." },
  { id: "fil_g3_brief_tet", owner: "minhanh", name: "Brief_chien_dich_Tet_2027.pdf", mime: "application/pdf", size: 1_843_200, kind: "pdf", ctxType: "task", ctxId: "task_ct_110", at: w("2026-11-04", "10:55"), text: "Brief chiến dịch Tết 2027." },
  { id: "fil_g3_tvc_script", owner: "tuan", name: "Kich_ban_TVC_30s_ban_nhap.pdf", mime: "application/pdf", size: 1_048_576, kind: "pdf", ctxType: "task", ctxId: "task_ct_115", at: w("2026-11-21", "15:50"), text: "Kịch bản TVC 30 giây, bản nháp." },
  { id: "fil_g3_campaign_photo", owner: "quocvu", name: "Bo_anh_campaign_dot1_01.png", mime: "image/png", size: 3_355_443, kind: "image", ctxType: "task", ctxId: "task_ct_116", at: w("2026-11-22", "14:50"), color: "#C23C49" },
  { id: "fil_g3_landing_draft", owner: "minhanh", name: "Noi_dung_landing_Tet_2027_v1.pdf", mime: "application/pdf", size: 734_003, kind: "pdf", ctxType: "task", ctxId: "task_ct_126", at: w("2026-11-23", "15:20"), text: "Nội dung landing page Tết 2027, bản 1." },
  { id: "fil_g3_ke_hoach_tet_v1", owner: "minhanh", name: "Ke_hoach_Marketing_Tet_2027_v1.0.pdf", mime: "application/pdf", size: 4_299_161, kind: "pdf", ctxType: "approval", ctxId: APPROVAL.tetPlan, at: w("2026-11-03", "16:15"), text: "Kế hoạch Marketing Tết 2027 phiên bản 1.0." },
  { id: "fil_g3_ke_hoach_tet_v2", owner: "minhanh", name: "Ke_hoach_Marketing_Tet_2027_v2.0.pdf", mime: "application/pdf", size: 5_033_164, kind: "pdf", ctxType: "approval", ctxId: APPROVAL.tetPlan, at: w("2026-11-05", "09:40"), text: "Kế hoạch Marketing Tết 2027 phiên bản 2.0: mục tiêu, thông điệp, kênh triển khai, ngân sách và timeline." },
  { id: "fil_g3_du_toan_tet", owner: "minhanh", name: "Du_toan_ngan_sach_Tet_2027.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 1_258_291, kind: "none", ctxType: "approval", ctxId: APPROVAL.tetPlan, at: w("2026-11-05", "09:41") },
  { id: "fil_g3_bao_gia_may_anh", owner: "thuha", name: "Bao_gia_may_anh.pdf", mime: "application/pdf", size: 612_352, kind: "pdf", ctxType: "approval", ctxId: APPROVAL.equipment, at: w("2026-11-04", "14:05"), text: "Báo giá 2 máy ảnh phục vụ sản xuất nội dung." },
  { id: "fil_g3_su_kien_ra_mat", owner: "nam", name: "Ke_hoach_su_kien_ra_mat.pdf", mime: "application/pdf", size: 2_202_009, kind: "pdf", ctxType: "approval", ctxId: APPROVAL.launchEvent, at: w("2026-11-03", "10:50"), text: "Kế hoạch tổ chức sự kiện ra mắt sản phẩm." },
  { id: "fil_g3_dao_tao_phan_tich", owner: "minhanh", name: "Chuong_trinh_dao_tao_phan_tich_du_lieu.pdf", mime: "application/pdf", size: 921_600, kind: "pdf", ctxType: "approval", ctxId: APPROVAL.training, at: w("2026-11-02", "14:50"), text: "Chương trình đào tạo phân tích dữ liệu Marketing." },
  { id: "fil_g3_ngan_sach_q4", owner: "thuha", name: "Dieu_chinh_ngan_sach_Q4_2026.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 487_424, kind: "none", ctxType: "approval", ctxId: APPROVAL.budgetQ4, at: w("2026-11-01", "09:50") }
];

interface ApprovalSpec {
  id: string;
  code: string;
  kind: "plan" | "purchase" | "event" | "training" | "budget" | "content" | "leave" | "other";
  title: string;
  description: string;
  requester: string;
  approvers: string[];
  due?: When;
  versions: { at: When; description?: string; files: string[]; note: string | null }[];
  /** Quyết định theo phiên bản (version_no bắt đầu từ 1). */
  decisions: { version: number; decision: "approved" | "changes_requested" | "rejected"; by: string; at: When; reason: string | null }[];
}

const APPROVALS: ApprovalSpec[] = [
  {
    id: APPROVAL.tetPlan, code: "PD-0107", kind: "plan", title: "Đề nghị phê duyệt kế hoạch Marketing Tết 2027", requester: "minhanh", approvers: ["trung"], due: w("2026-11-26", "17:00"),
    description: "Đề nghị phê duyệt kế hoạch triển khai chiến dịch Marketing Tết 2027, bao gồm: mục tiêu, thông điệp, kênh triển khai, ngân sách và timeline thực hiện.",
    versions: [
      { at: w("2026-11-03", "16:20"), files: ["fil_g3_ke_hoach_tet_v1"], note: "Tạo yêu cầu" },
      { at: w("2026-11-05", "09:42"), files: ["fil_g3_ke_hoach_tet_v2", "fil_g3_du_toan_tet"], note: "Cập nhật kế hoạch, điều chỉnh ngân sách theo góp ý" }
    ],
    decisions: [{ version: 1, decision: "changes_requested", by: "trung", at: w("2026-11-04", "10:15"), reason: "Bổ sung bảng dự toán chi tiết theo kênh và mốc giải ngân" }]
  },
  {
    id: APPROVAL.equipment, code: "PD-0106", kind: "purchase", title: "Đề nghị mua sắm thiết bị marketing (2 máy ảnh)", requester: "thuha", approvers: ["nam"], due: w("2026-11-27", "17:00"),
    description: "Mua 2 máy ảnh phục vụ sản xuất nội dung chiến dịch Tết và các sự kiện quý I/2027. Báo giá đính kèm.",
    versions: [{ at: w("2026-11-04", "14:10"), files: ["fil_g3_bao_gia_may_anh"], note: "Tạo yêu cầu" }], decisions: []
  },
  {
    id: APPROVAL.launchEvent, code: "PD-0105", kind: "event", title: "Đề xuất tổ chức sự kiện ra mắt sản phẩm", requester: "nam", approvers: ["trung"], due: w("2026-11-30", "17:00"),
    description: "Tổ chức sự kiện ra mắt khoá học mới cho khách hàng doanh nghiệp vào giữa tháng 1/2027. Kế hoạch, địa điểm và dự toán đính kèm.",
    versions: [{ at: w("2026-11-03", "11:00"), files: ["fil_g3_su_kien_ra_mat"], note: "Tạo yêu cầu" }], decisions: []
  },
  {
    id: APPROVAL.training, code: "PD-0104", kind: "training", title: "Đăng ký đào tạo: Phân tích dữ liệu Marketing", requester: "minhanh", approvers: ["nam"],
    description: "Đăng ký khoá đào tạo phân tích dữ liệu Marketing cho nhóm Nội dung (4 người) trong tháng 12/2026.",
    versions: [{ at: w("2026-11-02", "15:00"), files: ["fil_g3_dao_tao_phan_tich"], note: "Tạo yêu cầu" }],
    decisions: [{ version: 1, decision: "changes_requested", by: "nam", at: w("2026-11-03", "09:30"), reason: "Bổ sung lịch học cụ thể và chi phí dự kiến để cân đối ngân sách đào tạo" }]
  },
  {
    id: APPROVAL.budgetQ4, code: "PD-0103", kind: "budget", title: "Đề nghị điều chỉnh ngân sách Q4/2026", requester: "thuha", approvers: ["nam", "trung"], due: w("2026-11-28", "17:00"),
    description: "Điều chỉnh phân bổ ngân sách Marketing quý IV/2026 giữa các kênh theo kết quả tháng 10. Bảng điều chỉnh đính kèm.",
    versions: [{ at: w("2026-11-01", "10:00"), files: ["fil_g3_ngan_sach_q4"], note: "Tạo yêu cầu" }], decisions: []
  },
  {
    id: "apr_print_materials", code: "PD-0101", kind: "purchase", title: "Đề nghị in ấn tài liệu hội thảo khách hàng", requester: "minhanh", approvers: ["nam"],
    description: "In 300 bộ tài liệu cho hội thảo khách hàng doanh nghiệp ngày 05/11.",
    versions: [{ at: w("2026-10-28", "09:30"), files: [], note: "Tạo yêu cầu" }],
    decisions: [{ version: 1, decision: "approved", by: "nam", at: w("2026-10-29", "15:00"), reason: "Đồng ý, ưu tiên nhà in đã hợp tác" }]
  },
  {
    id: "apr_tiktok_budget", code: "PD-0102", kind: "budget", title: "Đề nghị tăng ngân sách quảng cáo TikTok tháng 11", requester: "khanhlinh", approvers: ["nam"],
    description: "Tăng ngân sách quảng cáo TikTok tháng 11 để thử nghiệm nội dung video ngắn.",
    versions: [{ at: w("2026-10-30", "10:00"), files: [], note: "Tạo yêu cầu" }],
    decisions: [{ version: 1, decision: "rejected", by: "nam", at: w("2026-10-31", "16:00"), reason: "Chưa có số liệu hiệu quả tháng 10; đề xuất lại sau báo cáo tháng" }]
  },
  {
    id: "apr_leave_quocvu", code: "PD-0108", kind: "leave", title: "Đăng ký nghỉ phép 2 ngày (03-04/12/2026)", requester: "quocvu", approvers: ["nam"], due: w("2026-11-30", "17:00"),
    description: "Nghỉ phép năm 2 ngày 03-04/12/2026 vì việc gia đình. Đã bàn giao việc thiết kế cho Minh Tuấn.",
    versions: [{ at: w("2026-11-23", "08:40"), files: [], note: "Tạo yêu cầu" }], decisions: []
  }
];

const DEPT_OF: Record<string, string> = { trung: "bgd", nam: "mkt", minhanh: "mkt", thuha: "mkt", khanhlinh: "mkt", quocvu: "mkt", lananh: "dt" };

function taskId(s: TaskSpec): string {
  return s.id ?? `task_${PREFIX[s.project].toLowerCase()}_${s.num}`;
}

let evN = 0;
function ev(taskIdV: string, actor: string | null, action: string, at: string, from: string | null, to: string | null, reason: string | null = null, data: unknown = null): Row {
  evN++;
  return { id: `tev_g3_${String(evN).padStart(4, "0")}`, tenant_id: T, task_id: taskIdV, actor_member_id: actor ? M(actor) : null, action, from_status: from, to_status: to, reason, data: data === null ? null : data, created_at: at };
}

export function tables(_world: Record<string, Row[]>): Record<string, Row[]> {
  evN = 0;
  const tasks: Row[] = [];
  const task_events: Row[] = [];
  const task_due_changes: Row[] = [];
  const task_evidence: Row[] = [];
  const task_comments: Row[] = [];
  const task_source_keys: Row[] = [];
  const fileName = new Map(FILES.map((f) => [f.id, f.name]));

  for (const s of TASKS) {
    const id = taskId(s);
    const code = `${PREFIX[s.project]}-${s.num}`;
    const created = iso(s.created);
    const requiresReview = s.requiresReview ?? true;
    const done = s.status === "done";
    const accepted = s.accepted ? iso(s.accepted) : ["accepted", "in_progress", "blocked", "review", "done"].includes(s.status) ? at(created, 20) : null;
    const started = s.started ? iso(s.started) : ["in_progress", "blocked", "review", "done"].includes(s.status) ? at(created, 60) : null;
    const submitted = s.submitted ? iso(s.submitted) : null;
    const completed = s.completed ? iso(s.completed) : null;
    const due = s.due ? iso(s.due) : null;
    const originalDue = s.originalDue ? iso(s.originalDue) : due;
    const checklist = (s.checklist ?? []).map(([text, d], i) => ({ id: `ck${i + 1}`, text, done: d }));
    const criteria = (s.criteria ?? []).map((text, i) => ({ id: `ac${i + 1}`, text, met: done }));
    const progress = s.progress ?? (done ? 100 : 0);
    const lastTouch = [created, accepted, started, submitted, completed, s.cancelled ? iso(s.cancelled.at) : null, s.blocked ? iso(s.blocked.at) : null, s.decline ? iso(s.decline.at) : null, s.progressNote ? iso(s.progressNote.at) : null, s.dueChange ? iso(s.dueChange.at) : null]
      .filter(Boolean)
      .sort()
      .pop() as string;
    let version = 1;
    const events: Row[] = [];
    const initial = s.status === "draft" ? "draft" : "assigned";
    events.push(ev(id, s.creator, s.status === "draft" ? "created" : "assigned", created, null, initial, null, s.assignee ? { assignee_member_id: M(s.assignee) } : null));
    if (s.decline) {
      events.push(ev(id, s.assignee, "declined", iso(s.decline.at), "assigned", "declined", s.decline.reason));
      version++;
    }
    if (accepted) {
      events.push(ev(id, s.assignee, "accepted", accepted, "assigned", "accepted"));
      version++;
    }
    if (started) {
      events.push(ev(id, s.assignee, "started", started, "accepted", "in_progress"));
      version++;
    }
    if (s.dueChange) {
      const dc = s.dueChange;
      const changedAt = iso(dc.at);
      task_due_changes.push({ id: `tdc_g3_${s.num}_${PREFIX[s.project].toLowerCase()}`, tenant_id: T, task_id: id, old_due_at: originalDue, new_due_at: due!, reason: dc.reason, changed_by: M(dc.by), changed_at: changedAt });
      events.push(ev(id, dc.by, "due_changed", changedAt, null, null, dc.reason, { old_due_at: originalDue, new_due_at: due }));
      version++;
    }
    for (const e of s.evidence ?? []) {
      const eat = iso(e.at);
      task_evidence.push({ id: `tevd_g3_${e.file.replace(/^fil_g3_/, "")}`, tenant_id: T, task_id: id, kind: "file", file_id: e.file, url: null, note: e.note ?? null, added_by: s.assignee ? M(s.assignee) : M(s.creator), created_at: eat, removed_at: null });
      events.push(ev(id, s.assignee ?? s.creator, "evidence_added", eat, null, null, null, { file_id: e.file, name: fileName.get(e.file) ?? null }));
    }
    for (const c of s.comments ?? []) {
      const cat = iso(c.at);
      task_comments.push({ id: `tcm_g3_${s.num}_${c.by}`, tenant_id: T, task_id: id, member_id: M(c.by), body: c.body, created_at: cat });
      events.push(ev(id, c.by, "commented", cat, null, null, null, { excerpt: c.body.slice(0, 120) }));
    }
    if (s.progressNote || (progress > 0 && !done && s.status !== "review")) {
      const pat = s.progressNote ? iso(s.progressNote.at) : at(started ?? created, 24 * 60);
      events.push(ev(id, s.assignee, "progress", pat, null, null, null, { progress, note: s.progressNote?.note ?? null }));
      version++;
    }
    if (s.blocked) {
      events.push(ev(id, s.assignee, "blocked", iso(s.blocked.at), "in_progress", "blocked", s.blocked.reason, { helper_member_id: M(s.blocked.helper), eta: s.blocked.eta }));
      version++;
    }
    if (submitted) {
      events.push(ev(id, s.assignee, "review_requested", submitted, "in_progress", "review"));
      version++;
    }
    if (completed) {
      const reviewer = s.reviewer ?? s.creator;
      events.push(requiresReview ? ev(id, reviewer, "approved", completed, "review", "done") : ev(id, s.assignee, "completed", completed, "in_progress", "done"));
      version++;
    }
    if (s.cancelled) {
      events.push(ev(id, s.creator, "cancelled", iso(s.cancelled.at), "accepted", "cancelled", s.cancelled.reason));
      version++;
    }
    task_events.push(...events);
    if (s.source) task_source_keys.push({ tenant_id: T, source_message_id: s.source.msg, idempotency_key: `fixture-${id}`, task_id: id });

    tasks.push({
      id, tenant_id: T, code, project_id: s.project, parent_id: null, title: s.title, description: s.desc ?? null,
      assignee_member_id: s.assignee ? M(s.assignee) : null, collaborator_ids: (s.collab ?? []).map(M), reviewer_member_id: s.reviewer ? M(s.reviewer) : null, created_by: M(s.creator),
      priority: s.priority ?? "medium", status: s.status, requires_review: requiresReview, original_due_at: originalDue, due_at: due, start_at: null,
      estimate_hours: s.est ?? null, depends_on: [], acceptance_criteria: JSON.stringify(criteria), checklist: JSON.stringify(checklist), tags: s.tags ?? [],
      progress, blocked_reason: s.blocked?.reason ?? null, blocked_helper_member_id: s.blocked ? M(s.blocked.helper) : null, blocked_eta: s.blocked?.eta ?? null,
      decline_reason: s.decline?.reason ?? null, source_message_id: s.source?.msg ?? null, source_conversation_id: s.source?.conv ?? null, kanban_rank: s.num,
      accepted_at: accepted, started_at: started, review_submitted_at: submitted, completed_at: completed, cancelled_at: s.cancelled ? iso(s.cancelled.at) : null, reopened_count: 0,
      created_at: created, updated_at: lastTouch, version, search_text: searchText(code, s.title, s.desc ?? "", (s.tags ?? []).join(" "))
    });
  }

  const files: Row[] = FILES.map((f) => ({
    id: f.id, tenant_id: T, owner_member_id: M(f.owner), name: f.name, mime: f.mime, size_bytes: f.size, checksum: sha(f.id), storage_key: null, status: "ready", scan_result: "clean", blocked_reason: null,
    image_quality: f.kind === "image" ? "original" : null, width: f.kind === "image" ? 1200 : null, height: f.kind === "image" ? 800 : null, duration_seconds: null, preview_kind: f.kind, preview_text: f.text ?? null,
    thumbnail_color: f.color ?? null, context_type: f.ctxType, context_id: f.ctxId, conversation_id: null, created_at: iso(f.at), ready_at: at(iso(f.at), 1), revoked_at: null, search_text: searchText(f.name, f.text ?? "")
  }));

  const approval_requests: Row[] = [];
  const approval_versions: Row[] = [];
  const approval_decisions: Row[] = [];
  for (const a of APPROVALS) {
    const created = iso(a.versions[0].at);
    let version = 1;
    let state: string = "pending";
    let decided: ApprovalSpec["decisions"][number] | null = null;
    a.versions.forEach((v, i) => {
      const no = i + 1;
      if (i > 0) version++;
      approval_versions.push({
        id: `apv_${a.id.replace(/^apr_/, "")}_${no}`, tenant_id: T, request_id: a.id, version_no: no, label: `v${no}.0`, description: v.description ?? a.description, file_ids: v.files,
        change_note: v.note, content_hash: sha({ title: a.title, description: v.description ?? a.description, files: v.files }), created_by: M(a.requester), created_at: iso(v.at)
      });
      for (const d of a.decisions.filter((x) => x.version === no)) {
        approval_decisions.push({ id: `apd_${a.id.replace(/^apr_/, "")}_${no}`, tenant_id: T, request_id: a.id, version_no: no, decision: d.decision, reason: d.reason, decided_by: M(d.by), decided_at: iso(d.at) });
        version++;
        state = d.decision;
        decided = d;
      }
      if (i > 0) state = "pending";
    });
    const lastDecision = decided as ApprovalSpec["decisions"][number] | null;
    const finalPending = state === "pending";
    const updated = [created, ...a.versions.map((v) => iso(v.at)), ...a.decisions.map((d) => iso(d.at))].sort().pop()!;
    approval_requests.push({
      id: a.id, tenant_id: T, code: a.code, kind: a.kind, title: a.title, description: a.versions[a.versions.length - 1].description ?? a.description, requester_member_id: M(a.requester),
      department_id: D(DEPT_OF[a.requester] ?? "mkt"), current_version_no: a.versions.length, approver_member_ids: a.approvers.map(M), state,
      reason_required_for: ["changes_requested", "rejected"], decided_by: !finalPending && lastDecision ? M(lastDecision.by) : null, decided_at: !finalPending && lastDecision ? iso(lastDecision.at) : null,
      decision_reason: !finalPending && lastDecision ? lastDecision.reason : null, due_at: a.due ? iso(a.due) : null, source_conversation_id: null,
      created_at: created, updated_at: updated, version, search_text: searchText(a.code, a.title, a.description)
    });
  }

  return { tasks, task_source_keys, task_events, task_due_changes, task_evidence, task_comments, files, approval_requests, approval_versions, approval_decisions };
}

/** Cột tổng hợp: số thứ tự mã việc lớn nhất của từng dự án (để mã việc mới tăng tiếp, ví dụ CT-135). */
export function finalize(all: Record<string, Row[]>): void {
  const maxByProject = new Map<string, number>();
  for (const t of all.tasks ?? []) {
    if (!t.project_id) continue;
    const n = Number(String(t.code).split("-").pop());
    if (Number.isFinite(n)) maxByProject.set(String(t.project_id), Math.max(maxByProject.get(String(t.project_id)) ?? 0, n));
  }
  for (const p of all.projects ?? []) {
    const n = maxByProject.get(String(p.id));
    if (n !== undefined && Number(p.task_seq ?? 0) < n) p.task_seq = n;
  }
}
