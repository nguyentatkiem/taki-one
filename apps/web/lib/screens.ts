/** Danh mục 40 màn hình (đặc tả mục 21): mã, tên, đường dẫn mẫu, nhóm sở hữu. Dùng cho trang /screens, nhãn breadcrumb và smoke test. */
export interface ScreenDef { code: string; title: string; path: string; group: "core" | "G1" | "G2" | "G3" | "G4" | "G5" | "G6" | "G7"; device: "desktop" | "mobile"; cta: string; match?: RegExp }

export const SCREENS: ScreenDef[] = [
  { code: "M01", title: "Đăng nhập và chọn doanh nghiệp", path: "/login", group: "core", device: "desktop", cta: "Đăng nhập" },
  { code: "M02", title: "Tổng quan sales", path: "/dashboard", group: "G6", device: "desktop", cta: "Xem cơ hội cần xử lý", match: /^\/dashboard/ },
  { code: "M03", title: "Bàn làm việc của tôi", path: "/workspace", group: "G6", device: "desktop", cta: "Bắt đầu xử lý", match: /^\/workspace/ },
  { code: "M04", title: "Danh sách lead", path: "/leads", group: "G1", device: "desktop", cta: "Thêm lead", match: /^\/leads$/ },
  { code: "M05", title: "Chi tiết lead", path: "/leads/lead_104", group: "G1", device: "desktop", cta: "Chuyển thành cơ hội", match: /^\/leads\/lead_/ },
  { code: "M06", title: "Nhập lead và xử lý trùng", path: "/leads/import", group: "G1", device: "desktop", cta: "Kiểm tra dữ liệu", match: /^\/leads\/import/ },
  { code: "M07", title: "Chia lead và kiểm soát SLA", path: "/leads/routing", group: "G1", device: "desktop", cta: "Lưu quy tắc", match: /^\/leads\/routing/ },
  { code: "M08", title: "Phân khúc và chấm điểm lead", path: "/leads/scoring", group: "G1", device: "desktop", cta: "Chạy thử quy tắc", match: /^\/leads\/scoring/ },
  { code: "M09", title: "Hồ sơ khách hàng 360", path: "/customers/cus_minhan", group: "G2", device: "desktop", cta: "Tạo cơ hội", match: /^\/customers\/cus_/ },
  { code: "M10", title: "Doanh nghiệp và người liên hệ", path: "/accounts/acc_minhan", group: "G2", device: "desktop", cta: "Thêm người liên hệ", match: /^\/accounts\// },
  { code: "M11", title: "Phân khúc khách hàng", path: "/segments", group: "G2", device: "desktop", cta: "Lưu phân khúc", match: /^\/segments/ },
  { code: "M12", title: "Pipeline bán hàng", path: "/pipeline", group: "G3", device: "desktop", cta: "Tạo cơ hội", match: /^\/pipeline$/ },
  { code: "M13", title: "Chi tiết cơ hội", path: "/opportunities/opp_102", group: "G3", device: "desktop", cta: "Cập nhật bước tiếp", match: /^\/opportunities\/opp_[^/]+$/ },
  { code: "M14", title: "Cấu hình pipeline", path: "/pipeline/settings", group: "G3", device: "desktop", cta: "Lưu phiên bản", match: /^\/pipeline\/settings/ },
  { code: "M15", title: "Lịch hẹn và hoạt động", path: "/activities", group: "G4", device: "desktop", cta: "Tạo lịch hẹn", match: /^\/activities/ },
  { code: "M16", title: "Cuộc gọi và ghi chú tư vấn", path: "/calls", group: "G4", device: "desktop", cta: "Lưu kết quả gọi", match: /^\/calls/ },
  { code: "M17", title: "Hộp thư khách hàng", path: "/inbox", group: "G4", device: "desktop", cta: "Gửi phản hồi", match: /^\/inbox/ },
  { code: "M18", title: "Kịch bản và chuỗi chăm sóc", path: "/sequences", group: "G4", device: "desktop", cta: "Gửi duyệt chuỗi", match: /^\/sequences/ },
  { code: "M19", title: "Danh mục sản phẩm và bảng giá", path: "/products", group: "G5", device: "desktop", cta: "Đề xuất cập nhật giá", match: /^\/products/ },
  { code: "M20", title: "Soạn báo giá", path: "/quotes/quo_102", group: "G5", device: "desktop", cta: "Gửi duyệt báo giá", match: /^\/quotes\/(quo_|new)/ },
  { code: "M21", title: "Duyệt giảm giá và ngoại lệ", path: "/approvals", group: "G5", device: "desktop", cta: "Duyệt phiên bản", match: /^\/approvals/ },
  { code: "M22", title: "Chốt thắng hoặc chốt mất", path: "/opportunities/opp_102/close", group: "G3", device: "desktop", cta: "Xác nhận kết quả", match: /^\/opportunities\/[^/]+\/close/ },
  { code: "M23", title: "Đơn hàng và bàn giao", path: "/orders", group: "G5", device: "desktop", cta: "Tạo yêu cầu bàn giao", match: /^\/orders/ },
  { code: "M24", title: "Thanh toán và công nợ liên kết", path: "/payments", group: "G5", device: "desktop", cta: "Mở đối soát", match: /^\/payments/ },
  { code: "M25", title: "Tái mua và gia hạn", path: "/renewals", group: "G2", device: "desktop", cta: "Tạo cơ hội tái mua", match: /^\/renewals/ },
  { code: "M26", title: "Dự báo doanh số", path: "/forecast", group: "G6", device: "desktop", cta: "Chốt snapshot dự báo", match: /^\/forecast/ },
  { code: "M27", title: "Hiệu suất đội sales", path: "/reports/team", group: "G6", device: "desktop", cta: "Xem nguyên nhân", match: /^\/reports\/team/ },
  { code: "M28", title: "Nguồn lead và đóng góp marketing", path: "/reports/marketing", group: "G6", device: "desktop", cta: "Xem giao dịch nguồn", match: /^\/reports\/marketing/ },
  { code: "M29", title: "Trợ lý AI Sales", path: "/assistant", group: "G7", device: "desktop", cta: "Tạo bản nháp hành động", match: /^\/assistant/ },
  { code: "M30", title: "AI Agent và tự động hóa", path: "/agents", group: "G7", device: "desktop", cta: "Chạy thử", match: /^\/agents/ },
  { code: "M31", title: "Vai trò và phân quyền", path: "/admin/roles", group: "G7", device: "desktop", cta: "Lưu phân quyền", match: /^\/admin\/roles/ },
  { code: "M32", title: "Kết nối và nhật ký hệ thống", path: "/admin/integrations", group: "G7", device: "desktop", cta: "Kiểm tra kết nối", match: /^\/admin\/integrations/ },
  { code: "M33", title: "Mobile bàn làm việc", path: "/workspace", group: "G6", device: "mobile", cta: "Xử lý lead mới" },
  { code: "M34", title: "Mobile danh sách lead", path: "/leads", group: "G1", device: "mobile", cta: "Thêm lead" },
  { code: "M35", title: "Mobile chi tiết khách hàng", path: "/customers/cus_minhan", group: "G2", device: "mobile", cta: "Tạo việc chăm sóc" },
  { code: "M36", title: "Mobile cơ hội bán hàng", path: "/opportunities/opp_102", group: "G3", device: "mobile", cta: "Cập nhật giai đoạn" },
  { code: "M37", title: "Mobile lịch và kết quả gọi", path: "/activities", group: "G4", device: "mobile", cta: "Lưu kết quả" },
  { code: "M38", title: "Mobile hộp thư khách hàng", path: "/inbox", group: "G4", device: "mobile", cta: "Gửi phản hồi" },
  { code: "M39", title: "Mobile phê duyệt báo giá", path: "/approvals/apr_q102_v3", group: "G5", device: "mobile", cta: "Duyệt phiên bản" },
  { code: "M40", title: "Mobile trợ lý AI", path: "/assistant", group: "G7", device: "mobile", cta: "Tạo việc nháp" }
];

/** Mã màn hình máy tính khớp đường dẫn hiện tại (cho breadcrumb "CRM / Mxx"). */
export function screenOf(path: string): ScreenDef | null {
  return SCREENS.find((s) => s.device === "desktop" && s.match?.test(path)) ?? null;
}
