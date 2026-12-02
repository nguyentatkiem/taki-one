// Nội địa hóa: tiếng Việt là ngôn ngữ nguồn; khóa là chính chuỗi tiếng Việt để mã dễ đọc.
// Thêm ngôn ngữ: thêm một bảng như EN rồi thêm lựa chọn trong Cài đặt.
export type Lang = 'vi' | 'en';
const EN: Record<string, string> = {
  'Trang chủ': 'Home', 'Inbox': 'Inbox', 'Tìm kiếm': 'Search', 'Việc của tôi': 'My tasks', 'Thông báo': 'Notifications',
  'KHÔNG GIAN': 'SPACES', 'WORKSPACE': 'WORKSPACE', 'Đồ thị tri thức': 'Knowledge graph', 'Duyệt tài liệu': 'Approvals', 'Tệp đính kèm': 'Files',
  'Thùng rác': 'Trash', 'Cài đặt': 'Settings', 'Quản trị': 'Admin', 'Chụp': 'Capture', 'Chia sẻ': 'Share', 'Quay lại': 'Back', 'Tiến': 'Forward',
  'Workspace đội nhóm': 'Team workspace', 'Workspace cá nhân': 'Personal workspace', 'Chủ sở hữu': 'Owner', 'Thành viên': 'Member', 'Khách': 'Guest',
  'Lưu trên máy': 'Saved on device', 'Chờ đồng bộ': 'Pending sync', 'Đã đồng bộ': 'Synced', 'Cần xử lý': 'Needs attention',
  'Tạo mới': 'New', 'Trang': 'Page', 'Cơ sở dữ liệu': 'Database', 'Freeform': 'Freeform', 'Mind Map': 'Mind Map',
  'Ghi lại điều đang làm': 'Capture what you are working on', 'Chụp một vùng rồi đưa ảnh vào đúng đoạn ghi chú.': 'Capture a region and drop it right where you are writing.',
  'Chụp vùng': 'Capture region', 'Tài liệu gần đây': 'Recent documents', 'Dự án ghim và đầu việc': 'Pinned projects and tasks',
  'Hôm nay': 'Today', 'Sắp tới': 'Upcoming', 'Quá hạn': 'Overdue', 'Đang chờ': 'Waiting', 'Chưa có hạn': 'No due date', 'Hoàn thành': 'Done', 'Lịch': 'Calendar', 'Tất cả việc nhóm': 'All team tasks',
  'Cần làm': 'To do', 'Đang làm': 'In progress', 'Chờ phản hồi': 'Waiting for reply',
  'Giao diện và tiếp cận': 'Appearance and accessibility', 'Ngôn ngữ': 'Language', 'Chủ đề': 'Theme', 'Cỡ chữ': 'Font size', 'Mật độ': 'Density', 'Giảm chuyển động': 'Reduce motion', 'Múi giờ': 'Time zone', 'Định dạng ngày': 'Date format',
  'Mở': 'Open', 'Tạo': 'Create', 'Tìm tài liệu hoặc gõ lệnh…': 'Search documents or type a command…', 'Chụp vùng màn hình': 'Capture screen region',
  'Bỏ qua điều hướng': 'Skip navigation', 'Đổi người dùng demo (kiểm tra quyền)': 'Switch demo user (permission check)', 'Tạo hoặc tham gia workspace': 'Create or join a workspace',
  'Chào {name}. Đây là những tài liệu và đầu việc gần nhất.': 'Hello {name}. Here are your latest documents and tasks.',
  'Đang xem': 'Viewing', 'Thu gọn / mở thanh bên': 'Collapse / expand sidebar', 'Tài liệu đang mở': 'Open documents',
};
let lang: Lang = 'vi';
export function setLang(l: Lang) { lang = l; document.documentElement.lang = l; }
export function getLang() { return lang; }
export function t(vi: string, vars?: Record<string, string | number>): string {
  let s = lang === 'en' ? EN[vi] ?? vi : vi;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace('{' + k + '}', String(v));
  return s;
}
/** Tỉ lệ chuỗi khung đã có bản dịch (báo cáo phạm vi dịch). */
export const coverage = () => Object.keys(EN).length;
