/**
 * Danh mục 40 màn hình (đặc tả mục 18, screens.json): mã, tên, đường dẫn mẫu, nhóm sở hữu, thiết bị, CTA chính.
 * M01-M32 máy tính (nhân viên, 1440px), M33-M40 cổng đối tác điện thoại (route /p/..., phiên partner riêng). Dùng cho /screens, footer và smoke test.
 */
export interface ScreenDef { code: string; title: string; path: string; group: "G1" | "G2" | "G3" | "G4" | "G5" | "G6"; device: "desktop" | "mobile"; cta: string }

export const SCREENS: ScreenDef[] = [
  { code: "M01", title: "Tổng quan kênh đối tác", path: "/dashboard", group: "G6", device: "desktop", cta: "Xem đối soát" },
  { code: "M02", title: "Danh sách đối tác", path: "/partners", group: "G1", device: "desktop", cta: "Mời đối tác" },
  { code: "M03", title: "Hồ sơ đăng ký hợp tác", path: "/applications/new", group: "G1", device: "desktop", cta: "Lưu bản nháp" },
  { code: "M04", title: "Thẩm định và phê duyệt", path: "/applications/AP-001", group: "G1", device: "desktop", cta: "Mở hồ sơ duyệt" },
  { code: "M05", title: "Hồ sơ đối tác 360", path: "/partners/P-001", group: "G1", device: "desktop", cta: "Xem bảng kê" },
  { code: "M06", title: "Thỏa thuận hợp tác", path: "/agreements/AGR-001", group: "G1", device: "desktop", cta: "Xem phiên bản" },
  { code: "M07", title: "Chương trình affiliate", path: "/programs", group: "G2", device: "desktop", cta: "Tạo chương trình" },
  { code: "M08", title: "Quy tắc tính hoa hồng", path: "/policies/POL-01", group: "G2", device: "desktop", cta: "Mô phỏng quy tắc" },
  { code: "M09", title: "Cấp bậc và thưởng mốc", path: "/tiers", group: "G2", device: "desktop", cta: "Xem mô phỏng" },
  { code: "M10", title: "Chiến dịch đối tác", path: "/campaigns/CP-001", group: "G2", device: "desktop", cta: "Mở tài nguyên" },
  { code: "M11", title: "Kho nội dung bán hàng", path: "/assets", group: "G2", device: "desktop", cta: "Xem tài nguyên" },
  { code: "M12", title: "Link giới thiệu và QR", path: "/links", group: "G2", device: "desktop", cta: "Tạo link" },
  { code: "M13", title: "Mã ưu đãi và giới thiệu", path: "/coupons", group: "G2", device: "desktop", cta: "Tạo mã" },
  { code: "M14", title: "Đăng ký khách giới thiệu", path: "/leads/new", group: "G3", device: "desktop", cta: "Gửi kiểm tra lead" },
  { code: "M15", title: "Xử lý trùng và tranh chấp lead", path: "/lead-cases/LD-010", group: "G3", device: "desktop", cta: "Xem bằng chứng" },
  { code: "M16", title: "Dòng thời gian ghi nhận", path: "/attribution/O-001", group: "G3", device: "desktop", cta: "Xem quyết định" },
  { code: "M17", title: "Đơn hàng từ đối tác", path: "/orders", group: "G3", device: "desktop", cta: "Mở chi tiết đơn" },
  { code: "M18", title: "Chi tiết tính hoa hồng", path: "/orders/O-004/calculation", group: "G4", device: "desktop", cta: "Xem bút toán" },
  { code: "M19", title: "Sổ hoa hồng", path: "/ledger", group: "G4", device: "desktop", cta: "Xem lịch sử" },
  { code: "M20", title: "Hoàn hủy và thu hồi", path: "/refunds/REF-004", group: "G4", device: "desktop", cta: "Xem ảnh hưởng" },
  { code: "M21", title: "Kỳ đối soát", path: "/periods/2026-11", group: "G4", device: "desktop", cta: "Mở kỳ đối soát" },
  { code: "M22", title: "Bảng kê hoa hồng", path: "/statements/ST-002", group: "G4", device: "desktop", cta: "Xem từng khoản" },
  { code: "M23", title: "Khiếu nại hoa hồng", path: "/disputes/CASE-010", group: "G5", device: "desktop", cta: "Phân công xử lý" },
  { code: "M24", title: "Lập đợt chi trả", path: "/payouts/PB-001", group: "G5", device: "desktop", cta: "Kiểm tra điều kiện" },
  { code: "M25", title: "Phê duyệt lệnh chi", path: "/payouts/PB-001/review", group: "G5", device: "desktop", cta: "Xem nội dung duyệt" },
  { code: "M26", title: "Theo dõi kết quả chi trả", path: "/payouts/tracking", group: "G5", device: "desktop", cta: "Đối chiếu trạng thái" },
  { code: "M27", title: "Gian lận và tạm giữ", path: "/risk/RISK-008", group: "G5", device: "desktop", cta: "Mở hồ sơ kiểm tra" },
  { code: "M28", title: "Hiệu quả theo đối tác", path: "/performance", group: "G6", device: "desktop", cta: "Xem theo chương trình" },
  { code: "M29", title: "Bảng xếp hạng chất lượng", path: "/ranking", group: "G6", device: "desktop", cta: "Xem tiêu chí" },
  { code: "M30", title: "Trợ lý AI cho đối tác", path: "/assistant", group: "G6", device: "desktop", cta: "Xem nguồn giải thích" },
  { code: "M31", title: "Phân quyền và nhật ký", path: "/admin/permissions", group: "G6", device: "desktop", cta: "Xem quyền hiệu lực" },
  { code: "M32", title: "Kết nối và chất lượng dữ liệu", path: "/admin/integrations", group: "G6", device: "desktop", cta: "Xem cấu hình" },
  { code: "M33", title: "Trang chủ đối tác", path: "/p", group: "G6", device: "mobile", cta: "Xem hoa hồng" },
  { code: "M34", title: "Đăng ký trên di động", path: "/p/join", group: "G1", device: "mobile", cta: "Lưu đăng ký" },
  { code: "M35", title: "Chia sẻ link giới thiệu", path: "/p/link", group: "G2", device: "mobile", cta: "Sao chép link" },
  { code: "M36", title: "Khách và đơn giới thiệu", path: "/p/referrals", group: "G3", device: "mobile", cta: "Xem đơn O 002" },
  { code: "M37", title: "Hoa hồng của tôi", path: "/p/commission", group: "G4", device: "mobile", cta: "Xem nguồn tính" },
  { code: "M38", title: "Xác nhận bảng kê", path: "/p/statement", group: "G4", device: "mobile", cta: "Xem bảng kê" },
  { code: "M39", title: "Tài khoản nhận tiền", path: "/p/profile", group: "G5", device: "mobile", cta: "Đề nghị thay đổi" },
  { code: "M40", title: "Hỗ trợ và khiếu nại", path: "/p/support", group: "G5", device: "mobile", cta: "Lưu yêu cầu" },
];

/** Tìm màn theo đường dẫn hiện tại (khớp mẫu: đoạn có mã như P-001, O-004, PB-001 coi là tham số). */
export function screenFor(path: string): ScreenDef | null {
  const norm = (p: string) => p.replace(/\/+$/, "") || "/";
  const target = norm(path);
  const exact = SCREENS.find((s) => norm(s.path) === target);
  if (exact) return exact;
  const toPattern = (p: string) => new RegExp("^" + norm(p).replace(/\/(AP-\d+|P-\d+|AGR-\d+|POL-\d+|CP-\d+|LD-\d+|O-\d+|REF-\d+|\d{4}-\d{2}|ST-\d+|CASE-\d+|PB-\d+|RISK-\d+)(?=\/|$)/g, "/[^/]+") + "$");
  return SCREENS.find((s) => toPattern(s.path).test(target)) ?? null;
}
