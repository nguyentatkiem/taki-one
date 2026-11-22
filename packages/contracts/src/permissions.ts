import type { Role } from './core';

/**
 * Ma trận quyền mặc định (đặc tả mục 19). "Theo cấp" = cần grant rõ trong membership.grants.
 * Đây là dữ liệu thuần; kiểm tra thật nằm ở server (packages/domain/permissions.ts).
 * Nút bị ẩn ở giao diện chỉ là UX, không phải biện pháp bảo vệ.
 */
export const ACTIONS = [
  'view',
  'brands.manage',
  'drafts.create',        // tạo skill và style draft
  'versions.release',     // phát hành phiên bản
  'production.run',       // chạy sản xuất
  'content.review',       // duyệt nội dung
  'publications.schedule',// lên lịch bản đã duyệt
  'autopublish.manage',   // bật tự đăng và hạn mức
  'connections.manage',   // kết nối và secret
  'workspace.manage',     // vai trò và workspace
  'budgets.manage',       // thay ngân sách (mục 18, 19: có audit)
  'incidents.manage',     // nhận, xử lý sự cố vận hành
] as const;
export type Action = (typeof ACTIONS)[number];

type Rule = 'yes' | 'no' | 'grant';
export const PERMISSION_MATRIX: Record<Action, Record<Role, Rule>> = {
  view:                    { owner: 'yes', manager: 'yes',   operator: 'yes',   reviewer: 'yes', viewer: 'yes' },
  'brands.manage':         { owner: 'yes', manager: 'yes',   operator: 'grant', reviewer: 'no',  viewer: 'no' },
  'drafts.create':         { owner: 'yes', manager: 'yes',   operator: 'yes',   reviewer: 'no',  viewer: 'no' },
  'versions.release':      { owner: 'yes', manager: 'yes',   operator: 'no',    reviewer: 'no',  viewer: 'no' },
  'production.run':        { owner: 'yes', manager: 'yes',   operator: 'yes',   reviewer: 'no',  viewer: 'no' },
  'content.review':        { owner: 'yes', manager: 'yes',   operator: 'no',    reviewer: 'yes', viewer: 'no' },
  'publications.schedule': { owner: 'yes', manager: 'yes',   operator: 'yes',   reviewer: 'no',  viewer: 'no' },
  'autopublish.manage':    { owner: 'yes', manager: 'grant', operator: 'no',    reviewer: 'no',  viewer: 'no' },
  'connections.manage':    { owner: 'yes', manager: 'grant', operator: 'no',    reviewer: 'no',  viewer: 'no' },
  'workspace.manage':      { owner: 'yes', manager: 'no',    operator: 'no',    reviewer: 'no',  viewer: 'no' },
  // Hai quyền bổ sung (đặc tả chưa có dòng riêng): đề xuất mặc định, đổi được qua grant
  'budgets.manage':        { owner: 'yes', manager: 'yes',   operator: 'no',    reviewer: 'no',  viewer: 'no' },
  'incidents.manage':      { owner: 'yes', manager: 'yes',   operator: 'yes',   reviewer: 'no',  viewer: 'no' },
};

export const ACTION_LABELS: Record<Action, string> = {
  view: 'Xem trong phạm vi',
  'brands.manage': 'Thương hiệu và kênh',
  'drafts.create': 'Tạo skill và style draft',
  'versions.release': 'Phát hành phiên bản',
  'production.run': 'Chạy sản xuất',
  'content.review': 'Duyệt nội dung',
  'publications.schedule': 'Lên lịch bản đã duyệt',
  'autopublish.manage': 'Bật tự đăng và hạn mức',
  'connections.manage': 'Kết nối và secret',
  'workspace.manage': 'Vai trò và workspace',
  'budgets.manage': 'Thay ngân sách',
  'incidents.manage': 'Xử lý sự cố',
};

export function can(role: Role | null | undefined, action: Action, grants: readonly string[] = []): boolean {
  if (!role) return false;
  const rule = PERMISSION_MATRIX[action][role];
  if (rule === 'yes') return true;
  if (rule === 'grant') return grants.includes(action);
  return false;
}
