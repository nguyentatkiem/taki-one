/**
 * Danh mục 40 màn hình (đặc tả mục 22): mã, tên, đường dẫn mẫu, nhóm sở hữu, thiết bị. Dùng cho trang /screens, footer
 * mã màn và smoke test. M01-M32 máy tính (1440px), M33-M40 điện thoại (390px, route /m/...; cùng API và quyền với máy tính).
 */
export interface ScreenDef { code: string; title: string; path: string; group: "G1" | "G2" | "G3" | "G4" | "G5" | "G6"; device: "desktop" | "mobile"; cta: string }

export const SCREENS: ScreenDef[] = [
  { code: "M01", title: "Trung tâm tri thức", path: "/dashboard", group: "G6", device: "desktop", cta: "Xem việc cần xử lý" },
  { code: "M02", title: "Bàn làm việc của tôi", path: "/my-work", group: "G6", device: "desktop", cta: "Mở việc ưu tiên" },
  { code: "M03", title: "Thư viện tài liệu", path: "/library", group: "G1", device: "desktop", cta: "Thêm tài liệu" },
  { code: "M04", title: "Không gian và bộ sưu tập", path: "/collections", group: "G1", device: "desktop", cta: "Tạo bộ sưu tập" },
  { code: "M05", title: "Nạp tài liệu và chọn nguồn", path: "/imports/new", group: "G1", device: "desktop", cta: "Kiểm tra trước khi nạp" },
  { code: "M06", title: "Theo dõi xử lý tài liệu", path: "/imports", group: "G1", device: "desktop", cta: "Mở lỗi cần xử lý" },
  { code: "M07", title: "Kiểm tra OCR và nguồn", path: "/imports/imp_001/ocr", group: "G1", device: "desktop", cta: "Xác nhận bản trích xuất" },
  { code: "M08", title: "Đối chiếu tài liệu trùng", path: "/duplicates", group: "G1", device: "desktop", cta: "Chọn cách xử lý" },
  { code: "M09", title: "Đọc tài liệu có nguồn", path: "/documents/doc_kb002", group: "G2", device: "desktop", cta: "Đề nghị chỉnh sửa" },
  { code: "M10", title: "Biên soạn và cộng tác", path: "/documents/doc_kb002/edit", group: "G2", device: "desktop", cta: "Gửi duyệt" },
  { code: "M11", title: "So sánh phiên bản", path: "/documents/doc_kb002/compare", group: "G2", device: "desktop", cta: "Xem phạm vi ảnh hưởng" },
  { code: "M12", title: "Hàng chờ phê duyệt", path: "/approvals", group: "G2", device: "desktop", cta: "Mở bản cần duyệt" },
  { code: "M13", title: "Phát hành và hiệu lực", path: "/releases", group: "G2", device: "desktop", cta: "Xem trước phát hành" },
  { code: "M14", title: "DNA doanh nghiệp", path: "/dna", group: "G3", device: "desktop", cta: "Mở trụ cột DNA" },
  { code: "M15", title: "Bộ câu hỏi nạp DNA", path: "/dna/questionnaire", group: "G3", device: "desktop", cta: "Lưu câu trả lời" },
  { code: "M16", title: "Hồ sơ DNA và bằng chứng", path: "/dna/statements/dna_dna008", group: "G3", device: "desktop", cta: "Đề nghị cập nhật" },
  { code: "M17", title: "DNA phòng ban và thương hiệu", path: "/dna/inheritance", group: "G3", device: "desktop", cta: "So sánh phần ghi đè" },
  { code: "M18", title: "Thư viện SOP", path: "/sops", group: "G4", device: "desktop", cta: "Tạo SOP từ mẫu" },
  { code: "M19", title: "Thiết kế SOP theo bước", path: "/sops/sop_sales01_v2/design", group: "G4", device: "desktop", cta: "Kiểm tra quy trình" },
  { code: "M20", title: "Sơ đồ luồng SOP", path: "/sops/sop_sales01_v1/flow", group: "G4", device: "desktop", cta: "Chạy thử quy trình" },
  { code: "M21", title: "Biểu mẫu và checklist", path: "/sops/sop_sales01_v1/checklist", group: "G4", device: "desktop", cta: "Xem trước biểu mẫu" },
  { code: "M22", title: "Chạy SOP và bàn giao việc", path: "/runs/run_001", group: "G4", device: "desktop", cta: "Mở việc ở Workspace" },
  { code: "M23", title: "Ngoại lệ và cải tiến SOP", path: "/sops/exceptions", group: "G4", device: "desktop", cta: "Tạo đề xuất cải tiến" },
  { code: "M24", title: "Xác nhận đã đọc và đào tạo", path: "/reading", group: "G4", device: "desktop", cta: "Xem người chưa hoàn tất" },
  { code: "M25", title: "Tìm kiếm có phân quyền", path: "/search", group: "G5", device: "desktop", cta: "Mở tài liệu nguồn" },
  { code: "M26", title: "Hỏi AI có dẫn nguồn", path: "/ask", group: "G5", device: "desktop", cta: "Mở nguồn trả lời" },
  { code: "M27", title: "Phản hồi và khoảng trống", path: "/feedback", group: "G5", device: "desktop", cta: "Tạo yêu cầu bổ sung" },
  { code: "M28", title: "Gói tri thức cho AI Agent", path: "/bundles", group: "G5", device: "desktop", cta: "Tạo bản gói nháp" },
  { code: "M29", title: "Kiểm thử chất lượng AI", path: "/eval", group: "G5", device: "desktop", cta: "Chạy bộ kiểm thử" },
  { code: "M30", title: "Sức khỏe kho và rà soát", path: "/health", group: "G6", device: "desktop", cta: "Mở danh sách cần rà" },
  { code: "M31", title: "Quyền, bảo mật và nhật ký", path: "/admin/permissions", group: "G6", device: "desktop", cta: "Xem quyền hiệu lực" },
  { code: "M32", title: "Kết nối và đồng bộ", path: "/admin/integrations", group: "G6", device: "desktop", cta: "Xem cấu hình kết nối" },
  { code: "M33", title: "Tri thức trên di động", path: "/m", group: "G6", device: "mobile", cta: "Mở việc của tôi" },
  { code: "M34", title: "Tìm tài liệu trên di động", path: "/m/search", group: "G5", device: "mobile", cta: "Mở kết quả đầu" },
  { code: "M35", title: "Đọc và xác nhận SOP", path: "/m/read/lr_001", group: "G4", device: "mobile", cta: "Xác nhận đã đọc" },
  { code: "M36", title: "Checklist công việc", path: "/m/checklist/run_001", group: "G4", device: "mobile", cta: "Mở bước tiếp" },
  { code: "M37", title: "Hỏi AI trên di động", path: "/m/ask", group: "G5", device: "mobile", cta: "Xem nguồn" },
  { code: "M38", title: "Góp tri thức từ thực tế", path: "/m/capture", group: "G1", device: "mobile", cta: "Lưu bản nháp" },
  { code: "M39", title: "Duyệt tài liệu trên di động", path: "/m/approve/apr_kb002_v2", group: "G2", device: "mobile", cta: "Mở bản so sánh" },
  { code: "M40", title: "Báo lỗi và yêu cầu cập nhật", path: "/m/issue", group: "G2", device: "mobile", cta: "Tạo yêu cầu sửa" }
];

/** Mã màn theo đường dẫn hiện tại (cho footer "Mxx / M40"). Ưu tiên khớp dài nhất, desktop trước. */
export function screenFor(path: string): ScreenDef | null {
  const pat = (p: string) => new RegExp(`^${p.split("?")[0].replace(/\/(doc|imp|dna|sop|run|lr|apr|ver|bdl)_[\w]+/g, "/[^/]+").replace(/\//g, "\\/")}$`);
  const exact = SCREENS.find((s) => s.path.split("?")[0] === path && s.device === "desktop") ?? SCREENS.find((s) => s.path.split("?")[0] === path);
  if (exact) return exact;
  const hits = SCREENS.filter((s) => pat(s.path).test(path) && !SCREENS.some((x) => x.path.split("?")[0] === path));
  return hits.sort((a, b) => (a.device === b.device ? b.path.length - a.path.length : a.device === "desktop" ? -1 : 1))[0] ?? null;
}
