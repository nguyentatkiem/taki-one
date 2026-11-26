/**
 * Fixtures nhóm G5: bảng tin, cộng đồng, ghi nhận, khảo sát, thông báo bắt buộc (xem docs/DEV_GUIDE.md).
 * Toàn bộ là dữ liệu minh hoạ (tên, nội dung, lượt tương tác là giả định).
 * - POST.absRollout: thông báo công ty ghim (Đức Trung, Ban Giám đốc).
 * - POST.aiTraining: bài cộng đồng "Đào tạo & Phát triển" của Minh Anh, có sự kiện, tệp PDF, khảo sát ẩn danh, ~11 bình luận.
 * - POST.tetLaunch: bài phòng Marketing, sự kiện 20/11, ảnh banner.
 * - post_kd_discount: chỉ phòng Kinh doanh (AC07), có tệp và bình luận.
 * - ANNOUNCEMENT.workRulesV2: v1 (01/11, mọi người đã xác nhận), v2 (24/11 08:30, yêu cầu xác nhận lại, 38/45 đã xác nhận).
 * - POLL.teamOuting: khảo sát định danh trong nhóm Marketing; poll_ai_modules: khảo sát ẩn danh gắn bài đào tạo.
 */
import { createHmac } from "node:crypto";
import type { Row } from "../util";
import { ago, at, searchText, sha, vn } from "../util";
import { ANNOUNCEMENT, C, D, M, POLL, POST, T } from "../ids";
import { ALL_EMPLOYEES, PEOPLE, deptMembers } from "../world";

export const extraOrder: string[] = ["post_event_registrations"];

/** Khoá công khai chỉ dùng cho phiếu ẩn danh minh hoạ (API chế độ demo cũng kiểm tra để chống bỏ phiếu hai lần). */
export const DEMO_POLL_PEPPER = "taki-demo-poll-pepper";
export function demoVoterHash(memberId: string, pollId: string): string {
  return createHmac("sha256", DEMO_POLL_PEPPER).update(`${memberId}:${pollId}`).digest("base64url");
}

const COMMUNITY_TRAINING = "cmt_training";

interface PostSpec {
  id: string;
  author: string;
  kind: string;
  title: string;
  body: string;
  audience: "company" | "department" | "community" | "members";
  ids: string[];
  label: string;
  community?: string | null;
  files?: string[];
  images?: string[];
  event?: Record<string, unknown> | null;
  poll?: string | null;
  recognition?: string | null;
  pinned?: boolean;
  important?: boolean;
  status?: string;
  published: string | null;
  scheduled?: string | null;
  hiddenReason?: string | null;
  hiddenBy?: string | null;
  allowComments?: boolean;
  source?: string | null;
  version?: number;
}

function postRow(s: PostSpec): Row {
  const created = s.published ?? ago(60);
  return {
    id: s.id, tenant_id: T, author_member_id: M(s.author), kind: s.kind, title: s.title, body: s.body,
    audience_type: s.audience, audience_ids: s.ids, audience_label: s.label, community_id: s.community ?? null,
    file_ids: s.files ?? [], image_file_ids: s.images ?? [], event: s.event ?? null, poll_id: s.poll ?? null, recognition_id: s.recognition ?? null,
    allow_comments: s.allowComments ?? true, comments_closed: false, pinned: Boolean(s.pinned), pinned_at: s.pinned ? s.published : null, important: Boolean(s.important),
    status: s.status ?? "published", scheduled_at: s.scheduled ?? null, published_at: s.published, hidden_reason: s.hiddenReason ?? null, hidden_by: s.hiddenBy ? M(s.hiddenBy) : null,
    source_conversation_id: s.source ?? null, created_at: created, updated_at: created, version: s.version ?? 1,
    search_text: searchText(s.title, s.body)
  };
}

function fileRow(f: { id: string; owner: string; name: string; mime: string; size: number; kind: "pdf" | "image" | "none"; text?: string; color?: string; ctx: string; ctxId: string; createdAt: string; width?: number; height?: number }): Row {
  return {
    id: f.id, tenant_id: T, owner_member_id: M(f.owner), name: f.name, mime: f.mime, size_bytes: f.size, checksum: sha(f.id), storage_key: null, status: "ready", scan_result: "clean", blocked_reason: null,
    image_quality: f.kind === "image" ? "optimized" : null, width: f.width ?? null, height: f.height ?? null, duration_seconds: null, preview_kind: f.kind, preview_text: f.text ?? null, thumbnail_color: f.color ?? null,
    context_type: f.ctx, context_id: f.ctxId, conversation_id: null, created_at: f.createdAt, ready_at: at(f.createdAt, 1), revoked_at: null, search_text: searchText(f.name, f.text)
  };
}

/** Chọn tất định một tập con (giữ thứ tự) theo bước nhảy. */
function every<T>(arr: T[], n: number, offset = 0): T[] {
  const out: T[] = [];
  for (let i = 0; i < arr.length && out.length < n; i++) out.push(arr[(i * 7 + offset) % arr.length]);
  return [...new Set(out)];
}

export function tables(_world: Record<string, Row[]>): Record<string, Row[]> {
  const everyone = PEOPLE.map((p) => p.key);
  const mkt = deptMembers("mkt");
  const kd = deptMembers("kd");

  // ------------------------------------------------------------ Cộng đồng "Đào tạo & Phát triển" (thêm mới, không sửa xương sống)
  const communities: Row[] = [
    { id: COMMUNITY_TRAINING, tenant_id: T, name: "Đào tạo & Phát triển", description: "Chương trình đào tạo nội bộ, lịch học, tài liệu và chia sẻ kinh nghiệm học tập của nhân viên TAKI.", topics: ["Đào tạo", "Kỹ năng", "AI"], icon: "graduation", color: "#B86B08", join_policy: "open", created_by: M("lananh"), created_at: vn("2025-02-01"), archived_at: null, version: 1 }
  ];
  const trainingKeys = everyone.filter((k) => !["kd7", "kd8", "kd9", "tc2"].includes(k));
  const community_members: Row[] = [
    ...trainingKeys.map((k) => ({ tenant_id: T, community_id: COMMUNITY_TRAINING, member_id: M(k), role: k === "lananh" || k === "minhanh" ? "manager" : "member", status: "active", joined_at: vn("2025-02-01") })),
    // Yêu cầu tham gia đang chờ duyệt ở cộng đồng "Chuyển đổi số" (chính sách duyệt)
    { tenant_id: T, community_id: "cmt_dx", member_id: M("hieu"), role: "member", status: "pending", joined_at: vn("2026-11-22", "15:10") }
  ];

  // ------------------------------------------------------------ Tệp đính kèm bài viết/thông báo
  const files: Row[] = [
    fileRow({ id: "fil_g5_ai_training_pdf", owner: "minhanh", name: "Chuong_trinh_dao_tao_AI_TAKI.pdf", mime: "application/pdf", size: 2_936_013, kind: "pdf", text: "Chương trình đào tạo Ứng dụng AI trong công việc hằng ngày: 4 học phần, tổng 8 giờ, trực tuyến. Học phần 1: Nhập môn và nguyên tắc an toàn dữ liệu. Học phần 2: Viết yêu cầu cho trợ lý AI. Học phần 3: Ứng dụng theo phòng ban. Học phần 4: Đánh giá rủi ro và quy trình duyệt.", ctx: "post", ctxId: POST.aiTraining, createdAt: vn("2026-11-23", "09:10") }),
    fileRow({ id: "fil_g5_abs_banner", owner: "minhanh", name: "Banner_dao_tao_ABS.png", mime: "image/png", size: 412_000, kind: "image", color: "#1260E8", text: "Đào tạo nội bộ: Ứng dụng ABS trong công việc", ctx: "post", ctxId: POST.tetLaunch, createdAt: vn("2026-11-12", "09:15"), width: 1200, height: 520 }),
    fileRow({ id: "fil_g5_abs_guide", owner: "trung", name: "Huong_dan_trien_khai_ABS.pdf", mime: "application/pdf", size: 1_288_490, kind: "pdf", text: "Hướng dẫn triển khai hệ thống ABS toàn công ty từ 16/11/2026: lịch đào tạo, đầu mối hỗ trợ từng phòng, quy trình báo cáo công việc.", ctx: "post", ctxId: POST.absRollout, createdAt: vn("2026-11-10", "10:50") }),
    fileRow({ id: "fil_g5_kd_policy", owner: "quocanh", name: "Chinh_sach_chiet_khau_dai_ly_T12.pdf", mime: "application/pdf", size: 845_000, kind: "pdf", text: "Chính sách chiết khấu đại lý tháng 12/2026, chỉ dùng nội bộ phòng Kinh doanh.", ctx: "post", ctxId: "post_kd_discount", createdAt: vn("2026-11-23", "15:50") }),
    fileRow({ id: "fil_g5_rules_v1", owner: "ngoclinh", name: "Quy_dinh_lam_viec_Phien_ban_1.pdf", mime: "application/pdf", size: 1_650_000, kind: "pdf", text: "Quy định làm việc của Công ty, phiên bản 1.", ctx: "announcement", ctxId: ANNOUNCEMENT.workRulesV2, createdAt: vn("2026-11-01", "08:20") }),
    fileRow({ id: "fil_g5_rules_v2", owner: "ngoclinh", name: "Quy_dinh_lam_viec_Phien_ban_2.pdf", mime: "application/pdf", size: 1_992_294, kind: "pdf", text: "Quy định làm việc của Công ty, phiên bản 2: làm việc linh hoạt tối đa 2 ngày/tuần, báo cáo công việc trên TAKI WORKSPACE, sử dụng tài nguyên CNTT, bảo mật thông tin.", ctx: "announcement", ctxId: ANNOUNCEMENT.workRulesV2, createdAt: vn("2026-11-24", "08:20") }),
    fileRow({ id: "fil_g5_family_day", owner: "baongoc", name: "Ngay_hoi_gia_dinh_TAKI.png", mime: "image/png", size: 356_000, kind: "image", color: "#C23C49", text: "Ngày hội gia đình TAKI cuối năm", ctx: "post", ctxId: "post_family_day", createdAt: vn("2026-11-21", "10:00"), width: 1200, height: 520 })
  ];

  // ------------------------------------------------------------ Khảo sát
  const polls: Row[] = [
    { id: POLL.teamOuting, tenant_id: T, question: "Chọn thời gian dã ngoại cuối năm của phòng Marketing", anonymous: false, multiple: false, results_visibility: "always", closes_at: vn("2026-11-30", "17:00"), status: "open", context_type: "conversation", context_id: C.marketing, created_by: M("nam"), created_at: vn("2026-11-23", "16:20"), version: 1 },
    { id: "poll_ai_modules", tenant_id: T, question: "Bạn muốn học phần nào được tổ chức trước?", anonymous: true, multiple: false, results_visibility: "after_vote", closes_at: vn("2026-11-27", "17:00"), status: "open", context_type: "post", context_id: POST.aiTraining, created_by: M("minhanh"), created_at: vn("2026-11-23", "09:20"), version: 1 }
  ];
  const poll_options: Row[] = [
    { id: "pop_outing_1", tenant_id: T, poll_id: POLL.teamOuting, label: "Thứ Bảy 12/12", position: 1 },
    { id: "pop_outing_2", tenant_id: T, poll_id: POLL.teamOuting, label: "Chủ nhật 13/12", position: 2 },
    { id: "pop_outing_3", tenant_id: T, poll_id: POLL.teamOuting, label: "Thứ Bảy 19/12", position: 3 },
    { id: "pop_ai_1", tenant_id: T, poll_id: "poll_ai_modules", label: "Viết yêu cầu cho trợ lý AI", position: 1 },
    { id: "pop_ai_2", tenant_id: T, poll_id: "poll_ai_modules", label: "Ứng dụng AI theo phòng ban", position: 2 },
    { id: "pop_ai_3", tenant_id: T, poll_id: "poll_ai_modules", label: "An toàn dữ liệu khi dùng AI", position: 3 }
  ];
  const identVote = (n: number, key: string, opt: string, minutes: number): Row => ({ id: `pvt_outing_${n}`, tenant_id: T, poll_id: POLL.teamOuting, option_id: opt, member_id: M(key), voter_hash: demoVoterHash(M(key), POLL.teamOuting), created_at: at(vn("2026-11-23", "16:30"), minutes) });
  // Phiếu ẩn danh minh hoạ: không lưu member_id (chỉ voter_hash), người bỏ phiếu là nhân sự không thuộc tài khoản chính của kịch bản
  const anonVote = (n: number, key: string, opt: string, minutes: number): Row => ({ id: `pvt_ai_${n}`, tenant_id: T, poll_id: "poll_ai_modules", option_id: opt, member_id: null, voter_hash: demoVoterHash(M(key), "poll_ai_modules"), created_at: at(vn("2026-11-23", "10:00"), minutes) });
  const poll_votes: Row[] = [
    identVote(1, "minhanh", "pop_outing_1", 2), identVote(2, "thuha", "pop_outing_1", 5), identVote(3, "khanhlinh", "pop_outing_2", 9), identVote(4, "quocvu", "pop_outing_3", 14), identVote(5, "tuan", "pop_outing_1", 20),
    anonVote(1, "dt1", "pop_ai_1", 3), anonVote(2, "dt2", "pop_ai_2", 8), anonVote(3, "sp1", "pop_ai_1", 15), anonVote(4, "sp2", "pop_ai_3", 21), anonVote(5, "kd1", "pop_ai_2", 40), anonVote(6, "kd4", "pop_ai_1", 55)
  ];

  // ------------------------------------------------------------ Ghi nhận đồng nghiệp (không quy đổi thành điểm KPI)
  const recognitions: Row[] = [
    { id: "rec_thuha", tenant_id: T, from_member_id: M("nam"), to_member_id: M("thuha"), contribution: "Đã chủ động triển khai chiến dịch \"Giới thiệu tính năng mới\": hoàn thiện bộ nội dung trước hạn, phối hợp tốt với nhóm thiết kế và hỗ trợ đồng nghiệp khi nhóm thiếu người. Rất đáng khen!", culture_value: "Chủ động", post_id: "post_rec_thuha", created_at: vn("2026-11-21", "16:40") },
    { id: "rec_quocbao", tenant_id: T, from_member_id: M("lananh"), to_member_id: M("dt1"), contribution: "Thiết kế lại học phần 2 của chương trình đào tạo AI theo góp ý của các phòng, kèm bộ bài tập thực hành dễ áp dụng.", culture_value: "Hợp tác", post_id: "post_rec_quocbao", created_at: vn("2026-11-19", "11:00") },
    { id: "rec_huy", tenant_id: T, from_member_id: M("duy"), to_member_id: M("huy"), contribution: "Hỗ trợ cả phòng Sản phẩm chuyển dữ liệu sang hệ thống mới ngoài giờ mà không gián đoạn công việc.", culture_value: "Tận tâm với học viên", post_id: "post_rec_huy", created_at: vn("2026-11-14", "17:05") }
  ];
  const cheerers = ["minhanh", "khanhlinh", "quocvu", "mailinh", "duclong", "quynh", "tuan", "phuongthao", "hieu", "yen", "lananh", "baongoc", "trung", "duy", "quocanh"];
  const recognition_cheers: Row[] = [
    ...cheerers.map((k, i) => ({ tenant_id: T, recognition_id: "rec_thuha", member_id: M(k), created_at: at(vn("2026-11-21", "16:45"), i * 7) })),
    ...["lananh", "dt2", "dt3", "ngoclinh", "nam"].map((k, i) => ({ tenant_id: T, recognition_id: "rec_quocbao", member_id: M(k), created_at: at(vn("2026-11-19", "11:10"), i * 9) })),
    ...["sp1", "sp2", "sp3", "cn1"].map((k, i) => ({ tenant_id: T, recognition_id: "rec_huy", member_id: M(k), created_at: at(vn("2026-11-14", "17:20"), i * 11) }))
  ];

  // ------------------------------------------------------------ Bài viết
  const posts: Row[] = [
    postRow({
      id: POST.absRollout, author: "trung", kind: "announcement", audience: "company", ids: [], label: "Toàn công ty", pinned: true, important: true,
      title: "Triển khai hệ thống ABS toàn công ty",
      body: "Kính gửi toàn thể CBNV,\n\nTừ ngày 16 tháng 11 năm 2026, công ty chính thức triển khai hệ thống ABS phục vụ quản lý công việc và dự án. Vui lòng theo dõi hướng dẫn chi tiết và tham gia các buổi đào tạo theo lịch của phòng mình.\n\n**Đầu mối hỗ trợ:**\n- Phòng Công nghệ: tài khoản, phân quyền, sự cố kỹ thuật\n- Phòng Đào tạo: lịch học và tài liệu hướng dẫn\n- Trưởng phòng: kế hoạch chuyển đổi công việc của phòng\n\nTài liệu hướng dẫn đính kèm bên dưới.",
      files: ["fil_g5_abs_guide"], published: vn("2026-11-10", "11:00")
    }),
    postRow({
      id: POST.aiTraining, author: "minhanh", kind: "training", audience: "community", ids: [COMMUNITY_TRAINING], label: "Cộng đồng: Đào tạo & Phát triển", community: COMMUNITY_TRAINING,
      title: "Ra mắt chương trình đào tạo mới: Ứng dụng AI trong công việc hằng ngày",
      body: "Công ty chính thức triển khai chương trình đào tạo \"Ứng dụng AI trong công việc\" từ tháng 11/2026, giúp mọi người nâng cao năng suất, tự động hoá công việc và khai thác hiệu quả các công cụ AI phổ biến.\n\n**Nội dung chính:**\n1. Nhập môn và nguyên tắc an toàn dữ liệu\n2. Viết yêu cầu cho trợ lý AI\n3. Ứng dụng theo từng phòng ban\n4. Đánh giá rủi ro và quy trình duyệt\n\n> Chỉ dùng công cụ AI đã được phòng Công nghệ duyệt; không dán dữ liệu khách hàng vào công cụ bên ngoài.\n\nĐăng ký tham gia ngay bên dưới, tài liệu chương trình đính kèm.",
      files: ["fil_g5_ai_training_pdf"], poll: "poll_ai_modules",
      event: { start_at: vn("2026-11-10", "08:30"), end_at: vn("2026-11-27", "17:00"), location: "Trực tuyến (Microsoft Teams)", mode: "online", registration_open: true, audience_note: "Toàn bộ nhân viên", agenda_note: "4 học phần (tổng 8 giờ)" },
      published: vn("2026-11-23", "09:20")
    }),
    postRow({
      id: POST.tetLaunch, author: "minhanh", kind: "event", audience: "department", ids: [D("mkt")], label: "Phòng Marketing",
      title: "Đăng ký tham gia đào tạo: Ứng dụng ABS trong công việc",
      body: "Phòng Marketing phối hợp cùng phòng Công nghệ tổ chức buổi đào tạo hướng dẫn sử dụng hệ thống ABS, giúp mọi người làm việc và phối hợp hiệu quả hơn.\n\nMọi người đăng ký trước 18/11 để phòng chuẩn bị tài khoản thực hành.",
      images: ["fil_g5_abs_banner"],
      event: { start_at: vn("2026-11-20", "14:00"), end_at: vn("2026-11-20", "16:00"), location: "Phòng đào tạo A", mode: "offline", registration_open: true, audience_note: "Phòng Marketing", agenda_note: null },
      published: vn("2026-11-12", "09:30")
    }),
    postRow({
      id: "post_kd_discount", author: "quocanh", kind: "post", audience: "department", ids: [D("kd")], label: "Phòng Kinh doanh",
      title: "Chính sách chiết khấu đại lý tháng 12/2026 (nội bộ phòng Kinh doanh)",
      body: "Gửi cả phòng chính sách chiết khấu đại lý áp dụng từ 01/12/2026. Tài liệu chỉ dùng nội bộ phòng, không chuyển tiếp ra ngoài.\n\n- Đại lý cấp 1: giữ nguyên mức hiện hành\n- Đại lý mới: hỗ trợ thêm trong 2 tháng đầu\n\nCó thắc mắc mọi người bình luận ngay bên dưới.",
      files: ["fil_g5_kd_policy"], published: vn("2026-11-23", "16:00")
    }),
    postRow({
      id: "post_ai_tips", author: "huy", kind: "post", audience: "community", ids: ["cmt_ai"], label: "Cộng đồng: AI ứng dụng", community: "cmt_ai",
      title: "5 mẫu câu yêu cầu giúp tóm tắt cuộc họp nhanh hơn",
      body: "Chia sẻ 5 mẫu câu mình dùng để nhờ trợ lý AI tóm tắt biên bản họp:\n\n1. Tóm tắt theo quyết định, việc cần làm, người phụ trách, hạn\n2. Liệt kê câu hỏi còn bỏ ngỏ\n3. So sánh với biên bản lần trước\n4. Viết lại cho người vắng mặt trong 5 dòng\n5. Đánh dấu chỗ cần người họp xác nhận\n\nLưu ý: bản tóm tắt chỉ là nháp, người chủ trì phải đọc lại trước khi gửi.",
      published: vn("2026-11-22", "14:15")
    }),
    postRow({
      id: "post_family_day", author: "baongoc", kind: "event", audience: "community", ids: ["cmt_culture"], label: "Cộng đồng: Văn hoá TAKI", community: "cmt_culture",
      title: "Ngày hội gia đình TAKI cuối năm 2026",
      body: "Ngày hội gia đình TAKI sẽ diễn ra sáng Thứ Bảy 19/12/2026 với các hoạt động cho cả người lớn và trẻ em. Mọi người đăng ký số người đi cùng để Ban tổ chức chuẩn bị.",
      images: ["fil_g5_family_day"],
      event: { start_at: vn("2026-12-19", "08:00"), end_at: vn("2026-12-19", "11:30"), location: "Công viên Thiên Văn Học, Hà Đông", mode: "offline", registration_open: true, audience_note: "Nhân viên và gia đình", agenda_note: null },
      published: vn("2026-11-21", "10:30")
    }),
    postRow({
      id: "post_rec_thuha", author: "nam", kind: "recognition", audience: "company", ids: [], label: "Toàn công ty", recognition: "rec_thuha",
      title: "Ghi nhận dành cho Thu Hà - Marketing", body: "Đã chủ động triển khai chiến dịch \"Giới thiệu tính năng mới\": hoàn thiện bộ nội dung trước hạn, phối hợp tốt với nhóm thiết kế và hỗ trợ đồng nghiệp khi nhóm thiếu người. Rất đáng khen!",
      published: vn("2026-11-21", "16:40")
    }),
    postRow({
      id: "post_rec_quocbao", author: "lananh", kind: "recognition", audience: "company", ids: [], label: "Toàn công ty", recognition: "rec_quocbao",
      title: "Ghi nhận dành cho Quốc Bảo - Đào tạo", body: "Thiết kế lại học phần 2 của chương trình đào tạo AI theo góp ý của các phòng, kèm bộ bài tập thực hành dễ áp dụng.",
      published: vn("2026-11-19", "11:00")
    }),
    postRow({
      id: "post_rec_huy", author: "duy", kind: "recognition", audience: "company", ids: [], label: "Toàn công ty", recognition: "rec_huy",
      title: "Ghi nhận dành cho Quang Huy - Công nghệ", body: "Hỗ trợ cả phòng Sản phẩm chuyển dữ liệu sang hệ thống mới ngoài giờ mà không gián đoạn công việc.",
      published: vn("2026-11-14", "17:05")
    }),
    postRow({
      id: "post_resale", author: "kd5", kind: "post", audience: "community", ids: ["cmt_mkt"], label: "Cộng đồng: Marketing", community: "cmt_mkt", status: "hidden",
      title: "Nhượng lại vé hội thảo cá nhân", body: "Mình có 2 vé hội thảo cá nhân muốn nhượng lại, ai cần nhắn riêng nhé.",
      published: vn("2026-11-20", "20:10"), hiddenReason: "Nội dung mua bán cá nhân, không phù hợp quy định của cộng đồng", hiddenBy: "baongoc", version: 2
    }),
    postRow({
      id: "post_nam_draft", author: "nam", kind: "post", audience: "department", ids: [D("mkt")], label: "Phòng Marketing", status: "draft",
      title: "Kế hoạch triển khai chiến dịch ABS - Giai đoạn 1",
      body: "Kính gửi anh/chị em phòng Marketing,\n\nĐể chuẩn bị cho chiến dịch ABS, team mình thống nhất kế hoạch triển khai Giai đoạn 1 như sau:\n- Hoàn thiện đề cương chi tiết và thông điệp chính\n- Chuẩn bị các ấn phẩm truyền thông (banner, email, bài viết)\n- Phối hợp với các phòng ban liên quan để rà soát nội dung\n\nMong mọi người xem, góp ý và cùng cập nhật tiến độ trong công việc được giao. Cảm ơn cả team!",
      published: null
    })
  ];
  // Bài nháp có thời điểm tạo riêng (không có published_at)
  const draft = posts.find((p) => p.id === "post_nam_draft")!;
  draft.created_at = vn("2026-11-24", "08:50");
  draft.updated_at = vn("2026-11-24", "09:05");

  // ------------------------------------------------------------ Phản ứng
  const trainingMembers = trainingKeys.map(M).filter((m) => m !== M("nam"));
  const reactRows = (postId: string, members: string[], emojis: [string, number][], start: string): Row[] => {
    const out: Row[] = [];
    let i = 0;
    for (const [emoji, n] of emojis) for (let k = 0; k < n && i < members.length; k++, i++) out.push({ tenant_id: T, post_id: postId, member_id: members[i], emoji, created_at: at(start, 3 + i * 4) });
    return out;
  };
  const post_reactions: Row[] = [
    ...reactRows(POST.aiTraining, every(trainingMembers, 36, 3), [["like", 24], ["love", 8], ["celebrate", 4]], vn("2026-11-23", "09:25")),
    ...reactRows(POST.absRollout, every(ALL_EMPLOYEES.filter((m) => m !== M("trung") && m !== M("nam")), 30, 1), [["like", 22], ["insightful", 6], ["celebrate", 2]], vn("2026-11-10", "11:05")),
    ...reactRows(POST.tetLaunch, mkt.filter((m) => m !== M("minhanh") && m !== M("nam")), [["like", 7], ["love", 2]], vn("2026-11-12", "09:40")),
    ...reactRows("post_kd_discount", kd.filter((m) => m !== M("quocanh")), [["like", 6], ["insightful", 2]], vn("2026-11-23", "16:05")),
    ...reactRows("post_ai_tips", ["mem_minhanh", "mem_thuha", "mem_lananh", "mem_dt1", "mem_cn1", "mem_hieu", "mem_trung"], [["like", 4], ["insightful", 3]], vn("2026-11-22", "14:30")),
    ...reactRows("post_family_day", every(ALL_EMPLOYEES.filter((m) => m !== M("baongoc")), 14, 5), [["love", 9], ["like", 5]], vn("2026-11-21", "10:40")),
    ...reactRows("post_rec_thuha", cheerers.map(M), [["celebrate", 9], ["like", 4]], vn("2026-11-21", "16:50"))
  ];

  // ------------------------------------------------------------ Bình luận
  let cn = 0;
  const post_comments: Row[] = [];
  const comment_likes: Row[] = [];
  const comment = (postId: string, key: string, body: string, when: string, parent: string | null = null, likes: string[] = []): string => {
    const id = `pcm_g5_${String(++cn).padStart(3, "0")}`;
    post_comments.push({ id, tenant_id: T, post_id: postId, parent_id: parent, member_id: M(key), body, created_at: when, edited_at: null, deleted_at: null });
    likes.forEach((k, i) => comment_likes.push({ tenant_id: T, comment_id: id, member_id: M(k), created_at: at(when, 2 + i * 3) }));
    return id;
  };
  // Bài đào tạo AI (cộng đồng): luồng bình luận M13
  const c1 = comment(POST.aiTraining, "thuha", "Tuyệt vời! Em rất mong chờ khoá học này, đặc biệt là phần ứng dụng AI vào công việc marketing. Cảm ơn team đã triển khai ạ!", vn("2026-11-23", "09:38"), null, ["minhanh", "khanhlinh", "quocvu", "tuan", "lananh", "dt1", "baongoc", "duy"]);
  comment(POST.aiTraining, "minhanh", "Cảm ơn Thu Hà! Học phần 3 sẽ có ví dụ riêng cho nhóm nội dung nhé.", vn("2026-11-23", "09:52"), c1, ["thuha", "quynh"]);
  comment(POST.aiTraining, "nam", "Nội dung rất thiết thực. Team Marketing sẽ cùng tham gia, mong sớm nhận lịch chi tiết từng học phần.", vn("2026-11-23", "10:05"), null, ["minhanh", "thuha", "khanhlinh", "lananh", "hieu"]);
  const c4 = comment(POST.aiTraining, "dt1", "Học phần 2 có bài tập thực hành trên dữ liệu thật của phòng không ạ?", vn("2026-11-23", "10:40"), null, ["dt2"]);
  comment(POST.aiTraining, "lananh", "Có em nhé, mỗi phòng sẽ chuẩn bị một bộ dữ liệu mẫu đã ẩn thông tin khách hàng.", vn("2026-11-23", "11:02"), c4, ["dt1", "minhanh", "huy"]);
  const c6 = comment(POST.aiTraining, "huy", "Lưu ý mọi người chỉ dùng các công cụ AI đã được phòng Công nghệ duyệt trong danh mục, không dán dữ liệu khách hàng vào công cụ bên ngoài.", vn("2026-11-23", "11:30"), null, ["lananh", "minhanh", "trung", "duy", "cn1", "ngoclinh"]);
  comment(POST.aiTraining, "minhanh", "Cảm ơn anh Huy, em sẽ bổ sung danh mục công cụ vào tài liệu học phần 1.", vn("2026-11-23", "11:41"), c6, ["huy"]);
  const c8 = comment(POST.aiTraining, "kd1", "Phòng Kinh doanh đăng ký học buổi chiều được không ạ?", vn("2026-11-23", "14:12"), null, ["kd2", "kd4"]);
  comment(POST.aiTraining, "dt4", "Được anh nhé, lịch buổi chiều có trong tài liệu đính kèm.", vn("2026-11-23", "14:30"), c8, []);
  comment(POST.aiTraining, "duy", "Đề xuất bổ sung phần đánh giá rủi ro khi dùng AI cho tính năng sản phẩm.", vn("2026-11-23", "16:20"), null, ["sp1", "sp2"]);
  comment(POST.aiTraining, "baongoc", "Truyền thông nội bộ sẽ đăng lịch nhắc trên kênh Toàn công ty mỗi sáng thứ Hai.", vn("2026-11-24", "08:45"), null, ["minhanh", "lananh"]);
  // Thông báo ABS
  comment(POST.absRollout, "lananh", "Phòng Đào tạo đã mở lịch học cho từng phòng, mọi người xem trong tài liệu đính kèm.", vn("2026-11-10", "11:20"), null, ["trung", "huy", "nam"]);
  comment(POST.absRollout, "huy", "Tài khoản ABS đã được cấp theo danh sách nhân sự, ai chưa đăng nhập được báo phòng Công nghệ nhé.", vn("2026-11-10", "13:05"), null, ["trung", "ngoclinh"]);
  comment(POST.absRollout, "quocanh", "Phòng Kinh doanh đã chuyển xong danh sách việc sang hệ thống mới.", vn("2026-11-17", "09:10"), null, ["trung"]);
  // Bài phòng Marketing
  comment(POST.tetLaunch, "khanhlinh", "Em đăng ký ạ, có cần mang máy tính cá nhân không chị?", vn("2026-11-12", "10:02"), null, ["minhanh"]);
  comment(POST.tetLaunch, "minhanh", "Có em nhé, phòng sẽ cấp tài khoản thực hành tại chỗ.", vn("2026-11-12", "10:15"), null, ["khanhlinh"]);
  comment(POST.tetLaunch, "quocvu", "Đã đăng ký, cảm ơn chị!", vn("2026-11-13", "08:40"), null, []);
  comment(POST.tetLaunch, "thuha", "Rất hữu ích! Mình đã đăng ký và mời cả team cùng tham gia.", vn("2026-11-14", "09:45"), null, ["minhanh", "nam"]);
  // Bài chỉ phòng Kinh doanh (AC07: người ngoài phòng không đọc được bình luận)
  comment("post_kd_discount", "kd2", "Mức hỗ trợ đại lý mới áp dụng cho đơn đầu tiên hay cả 2 tháng ạ?", vn("2026-11-23", "16:20"), null, ["kd3"]);
  comment("post_kd_discount", "quocanh", "Áp dụng cả 2 tháng em nhé, chi tiết trong tệp đính kèm.", vn("2026-11-23", "16:35"), null, ["kd2", "kd5"]);
  comment("post_kd_discount", "kd8", "Đại lý phía Nam có áp dụng cùng thời điểm không anh?", vn("2026-11-23", "17:10"), null, []);
  // Cộng đồng AI
  comment("post_ai_tips", "minhanh", "Mẫu số 4 rất hợp cho người vắng họp, cảm ơn anh!", vn("2026-11-22", "15:00"), null, ["huy", "thuha"]);
  // Ghi nhận
  comment("post_rec_thuha", "minhanh", "Xứng đáng lắm Thu Hà ơi!", vn("2026-11-21", "17:00"), null, ["thuha", "nam"]);
  comment("post_rec_thuha", "thuha", "Em cảm ơn anh Nam và cả team ạ!", vn("2026-11-21", "17:20"), null, ["nam", "minhanh"]);

  // ------------------------------------------------------------ Đăng ký sự kiện
  const post_event_registrations: Row[] = [
    ...["thuha", "quocvu", "mailinh", "tuan", "khanhlinh", "duclong", "quynh"].map((k, i) => ({ tenant_id: T, post_id: POST.tetLaunch, member_id: M(k), created_at: at(vn("2026-11-12", "10:00"), i * 25) })),
    ...["thuha", "khanhlinh", "dt1", "dt2", "kd1", "kd2", "sp1", "cn1", "hieu", "quynh", "ngoclinh", "maiphuong"].map((k, i) => ({ tenant_id: T, post_id: POST.aiTraining, member_id: M(k), created_at: at(vn("2026-11-23", "09:30"), i * 13) })),
    ...["minhanh", "lananh", "duy", "thuy"].map((k, i) => ({ tenant_id: T, post_id: "post_family_day", member_id: M(k), created_at: at(vn("2026-11-21", "11:00"), i * 30) }))
  ];

  // ------------------------------------------------------------ Lưu cá nhân
  const saved_items: Row[] = [
    { tenant_id: T, member_id: M("nam"), object_type: "post", object_id: POST.absRollout, created_at: vn("2026-11-10", "11:30") },
    { tenant_id: T, member_id: M("thuha"), object_type: "post", object_id: POST.aiTraining, created_at: vn("2026-11-23", "09:40") }
  ];

  // ------------------------------------------------------------ Báo cáo nội dung và kiểm duyệt
  const content_reports: Row[] = [
    { id: "rpt_g5_resale", tenant_id: T, object_type: "post", object_id: "post_resale", reporter_member_id: M("kd2"), reason: "Mua bán cá nhân trong cộng đồng công việc", status: "resolved", resolution: "Đã ẩn bài theo quy định cộng đồng", resolved_by: M("baongoc"), resolved_at: vn("2026-11-21", "08:40"), created_at: vn("2026-11-20", "21:00") },
    { id: "rpt_g5_ai_tips", tenant_id: T, object_type: "post", object_id: "post_ai_tips", reporter_member_id: M("sp3"), reason: "Đề nghị kiểm tra: bài nhắc tới công cụ AI chưa rõ đã được duyệt hay chưa", status: "open", resolution: null, resolved_by: null, resolved_at: null, created_at: vn("2026-11-23", "08:15") }
  ];
  const moderation_actions: Row[] = [
    { id: "mod_g5_pin_abs", tenant_id: T, object_type: "post", object_id: POST.absRollout, action: "pin", reason: "Thông báo triển khai áp dụng cho toàn công ty", actor_member_id: M("trung"), created_at: vn("2026-11-10", "11:01") },
    { id: "mod_g5_hide_resale", tenant_id: T, object_type: "post", object_id: "post_resale", action: "hide", reason: "Nội dung mua bán cá nhân, không phù hợp quy định của cộng đồng", actor_member_id: M("baongoc"), created_at: vn("2026-11-21", "08:40") }
  ];

  // ------------------------------------------------------------ Thông báo bắt buộc (AC08)
  const annId = ANNOUNCEMENT.workRulesV2;
  const v2Published = vn("2026-11-24", "08:30");
  const announcements: Row[] = [
    {
      id: annId, tenant_id: T, title: "Cập nhật Quy định làm việc của Công ty", issuer_department_id: D("ns"), issuer_member_id: M("ngoclinh"), current_version_no: 2,
      audience_type: "company", audience_ids: [], audience_label: "Toàn bộ nhân viên", ack_deadline: vn("2026-11-30", "17:00"), status: "published", post_id: null,
      published_at: vn("2026-11-01", "08:30"), created_at: vn("2026-11-01", "08:20"), updated_at: v2Published, version: 2,
      search_text: searchText("Cập nhật Quy định làm việc của Công ty", "làm việc linh hoạt báo cáo công việc bảo mật thông tin")
    }
  ];
  const v1Body = "Công ty ban hành Quy định làm việc áp dụng thống nhất cho toàn bộ nhân viên: giờ làm việc, nghỉ phép, báo cáo công việc, sử dụng tài sản và bảo mật thông tin.\n\nNhân viên đọc toàn văn trong tệp đính kèm và xác nhận đã đọc trước hạn.";
  const v2Body = "Công ty ban hành Phiên bản 2 của Quy định làm việc, áp dụng nhằm cập nhật một số nội dung quan trọng về chế độ làm việc, làm việc linh hoạt và các quy tắc sử dụng hệ thống nội bộ.\n\nPhiên bản mới yêu cầu xác nhận lại: xác nhận Phiên bản 1 không được tính cho Phiên bản 2.";
  const announcement_versions: Row[] = [
    { id: "annv_work_rules_1", tenant_id: T, announcement_id: annId, version_no: 1, body: v1Body, changes: JSON.stringify([]), file_ids: ["fil_g5_rules_v1"], requires_reack: true, created_by: M("ngoclinh"), created_at: vn("2026-11-01", "08:30") },
    {
      id: "annv_work_rules_2", tenant_id: T, announcement_id: annId, version_no: 2, body: v2Body,
      changes: JSON.stringify([
        "Bổ sung quy định về chế độ làm việc linh hoạt (tối đa 2 ngày/tuần).",
        "Cập nhật nguyên tắc quản lý và báo cáo công việc trên TAKI WORKSPACE.",
        "Làm rõ quy định về sử dụng tài nguyên và hệ thống CNTT của công ty.",
        "Điều chỉnh một số quy tắc về bảo mật thông tin."
      ]),
      file_ids: ["fil_g5_rules_v2"], requires_reack: true, created_by: M("ngoclinh"), created_at: v2Published
    }
  ];
  const announcement_recipients: Row[] = ALL_EMPLOYEES.map((m) => ({ tenant_id: T, announcement_id: annId, member_id: m }));
  // Chưa xác nhận Phiên bản 2: Hoàng Nam (đã mở xem, chưa xác nhận) và 6 người khác
  const notAckedV2 = new Set([M("nam"), M("khanhlinh"), M("tuan"), M("yen"), M("kd3"), M("kd7"), M("tc2")]);
  const viewedNotAcked = new Set([M("nam"), M("khanhlinh")]);
  const announcement_views: Row[] = [];
  const announcement_acks: Row[] = [];
  ALL_EMPLOYEES.forEach((m, i) => {
    const v1Seen = at(vn("2026-11-01", "08:40"), i * 17);
    announcement_views.push({ tenant_id: T, announcement_id: annId, version_no: 1, member_id: m, first_viewed_at: v1Seen });
    announcement_acks.push({ tenant_id: T, announcement_id: annId, version_no: 1, member_id: m, acked_at: at(v1Seen, 6) });
    if (!notAckedV2.has(m)) {
      const seen = at(v2Published, 2 + (i % 50));
      announcement_views.push({ tenant_id: T, announcement_id: annId, version_no: 2, member_id: m, first_viewed_at: seen });
      announcement_acks.push({ tenant_id: T, announcement_id: annId, version_no: 2, member_id: m, acked_at: at(seen, 3) });
    } else if (viewedNotAcked.has(m)) {
      announcement_views.push({ tenant_id: T, announcement_id: annId, version_no: 2, member_id: m, first_viewed_at: at(v2Published, 25) });
    }
  });

  return {
    communities, community_members, files, polls, poll_options, poll_votes, recognitions, recognition_cheers,
    posts, post_reactions, post_comments, comment_likes, content_reports, moderation_actions, saved_items,
    announcements, announcement_versions, announcement_recipients, announcement_views, announcement_acks,
    post_event_registrations
  };
}
