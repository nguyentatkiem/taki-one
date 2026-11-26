/**
 * Menu trái của TAKI VIDEO AGENT: MỘT nguồn dùng chung cho web (AppShell) và API (GET /api/taki/v1/summary, trường nav).
 * Sửa menu thì sửa ở đây; web chỉ gắn thêm biểu tượng theo `to`.
 * Menu hiện không chia nhóm và không lọc theo quyền nên chỉ có một nhóm.
 */
export const NAV_GROUP = 'TAKI VIDEO AGENT';

export const NAV_ITEMS: { to: string; label: string; match: string[] }[] = [
  { to: '/overview', label: 'Tổng quan', match: ['/overview'] },
  { to: '/brands', label: 'Thương hiệu & kênh', match: ['/brands', '/channels'] },
  { to: '/radar', label: 'Radar thị trường', match: ['/radar'] },
  { to: '/opportunities', label: 'Cơ hội viral', match: ['/opportunities'] },
  { to: '/skills', label: 'Thư viện skill', match: ['/skills'] },
  { to: '/styles', label: 'Phong cách video', match: ['/styles'] },
  { to: '/agents', label: 'Quản lý agent', match: ['/agents'] },
  { to: '/runs', label: 'Nhật ký Agent', match: ['/runs'] },
  { to: '/production', label: 'Xưởng sản xuất', match: ['/production'] },
  { to: '/approvals', label: 'Duyệt & lịch đăng', match: ['/approvals', '/calendar'] },
  { to: '/analytics', label: 'Hiệu quả & cải tiến', match: ['/analytics', '/learning'] },
  { to: '/assets', label: 'Kho tài nguyên', match: ['/assets'] },
  { to: '/settings', label: 'Cài đặt', match: ['/settings', '/operations'] },
];

export const takiOneNav = () => [{ group: NAV_GROUP, items: NAV_ITEMS.map((n) => ({ label: n.label, path: n.to })) }];
