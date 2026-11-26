/**
 * Danh mục 40 màn hình (đặc tả mục 22): mã, tên, đường dẫn mẫu, nhóm sở hữu, thiết bị. Dùng cho trang /screens, footer
 * mã màn và smoke test. M01-M32 máy tính (1440px), M33-M40 điện thoại (390px) dùng cùng route ở bề ngang hẹp.
 */
export interface ScreenDef { code: string; title: string; path: string; group: "G1" | "G2" | "G3" | "G4" | "G5" | "G6"; device: "desktop" | "mobile"; cta: string }

export const SCREENS: ScreenDef[] = [
  { code: "M01", title: "Tổng quan giao dịch", path: "/dashboard", group: "G6", device: "desktop", cta: "Xem việc cần xử lý" },
  { code: "M02", title: "Bàn làm việc của tôi", path: "/my-work", group: "G6", device: "desktop", cta: "Mở hàng chờ" },
  { code: "M03", title: "Danh sách đơn hàng", path: "/orders", group: "G1", device: "desktop", cta: "Tạo đơn hàng" },
  { code: "M04", title: "Tạo đơn từ CRM", path: "/orders/new", group: "G1", device: "desktop", cta: "Lưu đơn nháp" },
  { code: "M05", title: "Chi tiết đơn hàng", path: "/orders/ord_201", group: "G1", device: "desktop", cta: "Tạo yêu cầu thay đổi" },
  { code: "M06", title: "Dòng hàng và quyền lợi", path: "/orders/ord_201/lines", group: "G1", device: "desktop", cta: "Lưu bản nháp" },
  { code: "M07", title: "Điều chỉnh và hủy đơn", path: "/orders/ord_201/changes", group: "G1", device: "desktop", cta: "Gửi duyệt thay đổi" },
  { code: "M08", title: "Danh sách hợp đồng", path: "/contracts", group: "G2", device: "desktop", cta: "Soạn hợp đồng" },
  { code: "M09", title: "Thư viện mẫu hợp đồng", path: "/contracts/templates", group: "G2", device: "desktop", cta: "Tạo phiên bản mẫu" },
  { code: "M10", title: "Soạn và kiểm tra hợp đồng", path: "/contracts/ctr_204/editor", group: "G2", device: "desktop", cta: "Gửi duyệt nội dung" },
  { code: "M11", title: "So sánh phiên bản hợp đồng", path: "/contracts/ctr_202/compare", group: "G2", device: "desktop", cta: "Gửi lại phê duyệt" },
  { code: "M12", title: "Trung tâm phê duyệt", path: "/approvals", group: "G6", device: "desktop", cta: "Mở yêu cầu duyệt" },
  { code: "M13", title: "Thiết lập luồng ký", path: "/contracts/ctr_202/signing/setup", group: "G2", device: "desktop", cta: "Tạo yêu cầu ký" },
  { code: "M14", title: "Theo dõi ký và bằng chứng", path: "/contracts/ctr_202/signing", group: "G2", device: "desktop", cta: "Kiểm tra trạng thái" },
  { code: "M15", title: "Phụ lục và nghĩa vụ", path: "/contracts/ctr_201/obligations", group: "G2", device: "desktop", cta: "Tạo phụ lục" },
  { code: "M16", title: "Lịch thu tiền nhiều đợt", path: "/orders/ord_201/schedule", group: "G3", device: "desktop", cta: "Đề xuất lịch mới" },
  { code: "M17", title: "Yêu cầu thanh toán", path: "/payment-requests", group: "G3", device: "desktop", cta: "Tạo yêu cầu thu" },
  { code: "M18", title: "Trang thanh toán của khách", path: "/portal/pay/pr_202_01", group: "G5", device: "desktop", cta: "Xem thông tin thu" },
  { code: "M19", title: "Giao dịch thu tiền", path: "/payments", group: "G3", device: "desktop", cta: "Ghi nhận chờ kiểm tra" },
  { code: "M20", title: "Phân bổ tiền vào đơn", path: "/payments/rcpt_tx005/allocate", group: "G3", device: "desktop", cta: "Lưu đề xuất phân bổ" },
  { code: "M21", title: "Đối soát ngân hàng và cổng thu", path: "/reconciliation", group: "G4", device: "desktop", cta: "Duyệt khớp giao dịch" },
  { code: "M22", title: "Giao dịch chưa khớp", path: "/reconciliation/exceptions", group: "G4", device: "desktop", cta: "Phân công xử lý" },
  { code: "M23", title: "Công nợ và tuổi nợ", path: "/receivables", group: "G4", device: "desktop", cta: "Mở danh sách quá hạn" },
  { code: "M24", title: "Nhắc thanh toán", path: "/receivables/reminders", group: "G4", device: "desktop", cta: "Xem trước lịch gửi" },
  { code: "M25", title: "Hoàn tiền và tranh chấp", path: "/refunds", group: "G4", device: "desktop", cta: "Mở hồ sơ hoàn" },
  { code: "M26", title: "Hóa đơn và chứng từ", path: "/invoices", group: "G5", device: "desktop", cta: "Tạo yêu cầu hóa đơn" },
  { code: "M27", title: "Bàn giao và nghiệm thu", path: "/handoff", group: "G5", device: "desktop", cta: "Mở checklist bàn giao" },
  { code: "M28", title: "Cổng hồ sơ khách hàng", path: "/portal", group: "G5", device: "desktop", cta: "Xem hồ sơ của tôi" },
  { code: "M29", title: "Báo cáo thu tiền và chuyển đổi", path: "/reports", group: "G6", device: "desktop", cta: "Xem giao dịch nguồn" },
  { code: "M30", title: "Trợ lý AI giao dịch", path: "/assistant", group: "G6", device: "desktop", cta: "Tạo đề xuất xử lý" },
  { code: "M31", title: "Quy tắc phê duyệt và phân quyền", path: "/admin/policies", group: "G6", device: "desktop", cta: "Lưu bản cấu hình" },
  { code: "M32", title: "Kết nối và nhật ký hệ thống", path: "/admin/integrations", group: "G6", device: "desktop", cta: "Kiểm tra kết nối" },
  { code: "M33", title: "Mobile bàn làm việc", path: "/my-work", group: "G6", device: "mobile", cta: "Mở việc ưu tiên" },
  { code: "M34", title: "Mobile danh sách đơn", path: "/orders", group: "G1", device: "mobile", cta: "Lọc đơn hàng" },
  { code: "M35", title: "Mobile chi tiết đơn", path: "/orders/ord_201", group: "G1", device: "mobile", cta: "Xem lịch thu" },
  { code: "M36", title: "Mobile duyệt hợp đồng", path: "/approvals/apr_302", group: "G6", device: "mobile", cta: "Xem bản cần duyệt" },
  { code: "M37", title: "Mobile thanh toán của khách", path: "/portal/pay/pr_202_01", group: "G5", device: "mobile", cta: "Xem hướng dẫn" },
  { code: "M38", title: "Mobile kiểm tra khoản thu", path: "/payments/rcpt_tx006", group: "G3", device: "mobile", cta: "Mở đối chiếu" },
  { code: "M39", title: "Mobile công nợ và nhắc thu", path: "/receivables", group: "G4", device: "mobile", cta: "Xem trước nhắc thu" },
  { code: "M40", title: "Mobile duyệt hoàn tiền", path: "/refunds/rf_205", group: "G4", device: "mobile", cta: "Xem hồ sơ hoàn" }
];

/** Mã màn theo đường dẫn hiện tại (cho footer "Mxx / M40"). Ưu tiên khớp dài nhất, desktop trước. */
export function screenFor(path: string): ScreenDef | null {
  const pat = (p: string) => new RegExp(`^${p.split("?")[0].replace(/\/(ord|ctr|rcpt|pr|apr|rf)_[\w]+/g, "/[^/]+").replace(/\//g, "\\/")}$`);
  const exact = SCREENS.find((s) => s.path.split("?")[0] === path && s.device === "desktop") ?? SCREENS.find((s) => s.path.split("?")[0] === path);
  if (exact) return exact;
  const hits = SCREENS.filter((s) => pat(s.path).test(path) && !SCREENS.some((x) => x.path.split("?")[0] === path));
  return hits.sort((a, b) => (a.device === b.device ? b.path.length - a.path.length : a.device === "desktop" ? -1 : 1))[0] ?? null;
}
