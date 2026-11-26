/**
 * Phân quyền TAKI Đối tác · CTV · Affiliate (App 10) theo đặc tả mục 2 và 17.
 *
 * Hai loại phiên tách biệt:
 * - Nhân viên (SSO nhân viên ở bản thật): vai trò dưới đây + phạm vi bản ghi (lib/access.ts). Token nhân viên không có danh tính đối tác.
 * - Đối tác (cổng /api/v1/portal/*): chỉ dữ liệu của chính đối tác lấy từ phiên; token đối tác KHÔNG dùng được endpoint quản trị.
 *
 * Nguyên tắc cứng:
 * - Admin kỹ thuật vận hành kết nối, tài khoản và job; KHÔNG mặc định xem số tài khoản nhận tiền hay đổi hoa hồng (AC03).
 * - Tách người lập và người duyệt cho bảng kê, đổi tài khoản nhận tiền, điều chỉnh và lệnh chi (AC33).
 * - Trưởng nhóm chỉ thấy số tổng hợp được cho phép; không tự xem tài khoản nhận tiền, hồ sơ định danh hay khách của thành viên.
 * - AI chỉ đọc; không có công cụ ghi (AC39).
 */
export const PERMISSIONS = [
  "dashboard.read",
  // Đối tác, hồ sơ đăng ký, membership, thoả thuận
  "partner.read", "partner.manage", "partner.export", "application.create", "application.review", "membership.manage", "agreement.manage",
  // Chương trình, chính sách, cấp bậc, chiến dịch, tài nguyên, link, coupon
  "program.read", "program.manage", "policy.propose", "policy.approve", "campaign.manage", "asset.manage", "link.manage", "coupon.manage",
  // Lead, attribution
  "lead.read", "lead.create", "lead.review", "attribution.read", "attribution.decide",
  // Đơn, hoa hồng, sổ
  "order.read", "commission.read", "ledger.read", "source.ingest", "release.run",
  // Đối soát, bảng kê, khiếu nại, điều chỉnh
  "period.manage", "statement.prepare", "statement.read", "dispute.read", "dispute.handle", "adjustment.propose", "adjustment.approve",
  // Chi trả
  "payout.prepare", "payout.approve", "payout.dispatch", "payout.read", "payout_profile.read_masked", "payout_profile.verify",
  // Rủi ro, báo cáo, AI
  "risk.read", "risk.handle", "report.read", "ranking.read", "ai.use",
  // Quyền, nhật ký, kết nối
  "acl.inspect", "audit.read", "admin.integrations", "admin.ops", "admin.roles"
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Quyền của phiên đối tác (cổng). Mọi truy vấn cổng lọc theo partner_id của phiên, không theo tham số URL. */
export const PORTAL_PERMISSIONS = ["portal.home", "portal.links", "portal.referrals", "portal.commission", "portal.statement.respond", "portal.payout_profile.request", "portal.support", "portal.ai"] as const;
export type PortalPermission = (typeof PORTAL_PERMISSIONS)[number];

export interface RoleDef {
  label: string;
  description: string;
  permissions: Permission[];
}

export const ROLES: Record<string, RoleDef> = {
  owner: {
    label: "Chủ doanh nghiệp",
    description: "Xem tổng thể theo tổ chức được cấp quyền; duyệt chính sách và điều chỉnh có thẩm quyền; không tự gửi chi",
    permissions: ["dashboard.read", "partner.read", "program.read", "policy.approve", "lead.read", "attribution.read", "order.read", "commission.read", "ledger.read", "statement.read", "dispute.read", "adjustment.approve", "payout.read", "payout.approve", "risk.read", "report.read", "ranking.read", "ai.use", "audit.read", "acl.inspect"]
  },
  channel_manager: {
    label: "Quản lý kênh đối tác",
    description: "Hồ sơ đối tác, thẩm định, chiến dịch, tài nguyên, link/coupon, đề xuất và mô phỏng chính sách; không duyệt chính sách của chính mình",
    permissions: ["dashboard.read", "partner.read", "partner.manage", "partner.export", "application.create", "application.review", "membership.manage", "agreement.manage", "program.read", "program.manage", "policy.propose", "campaign.manage", "asset.manage", "link.manage", "coupon.manage", "lead.read", "lead.create", "lead.review", "attribution.read", "attribution.decide", "order.read", "commission.read", "ledger.read", "statement.read", "dispute.read", "dispute.handle", "adjustment.propose", "payout.read", "risk.read", "risk.handle", "report.read", "ranking.read", "ai.use"]
  },
  sales: {
    label: "Sales",
    description: "Tiếp nhận lead được phân công; người phụ trách sales khác đối tác được hưởng hoa hồng",
    permissions: ["dashboard.read", "lead.read", "partner.read", "program.read", "order.read", "ai.use"]
  },
  reconciler: {
    label: "Vận hành đối soát",
    description: "Kỳ đối soát, bảng kê, xử lý khiếu nại, lập đợt chi (maker); không tự duyệt đợt mình lập",
    permissions: ["dashboard.read", "partner.read", "program.read", "lead.read", "attribution.read", "order.read", "commission.read", "ledger.read", "source.ingest", "release.run", "period.manage", "statement.prepare", "statement.read", "dispute.read", "dispute.handle", "adjustment.propose", "payout.prepare", "payout.read", "payout_profile.read_masked", "risk.read", "report.read", "ai.use"]
  },
  approver: {
    label: "Người duyệt chi",
    description: "Duyệt điều chỉnh và lệnh chi theo hash (checker); xác minh độc lập tài khoản nhận tiền",
    permissions: ["dashboard.read", "partner.read", "program.read", "order.read", "commission.read", "ledger.read", "statement.read", "dispute.read", "adjustment.approve", "payout.read", "payout.approve", "payout_profile.read_masked", "payout_profile.verify", "risk.read", "report.read", "ai.use"]
  },
  finance: {
    label: "Tài chính",
    description: "Gửi lệnh chi đã duyệt sang App 05 và đối chiếu kết quả; không tự lập hoặc tự duyệt",
    permissions: ["dashboard.read", "partner.read", "order.read", "commission.read", "ledger.read", "statement.read", "payout.read", "payout.dispatch", "payout_profile.read_masked", "report.read", "ai.use"]
  },
  risk_officer: {
    label: "Kiểm soát rủi ro",
    description: "Xem tín hiệu, mở hồ sơ kiểm tra, tạm giữ có lý do và thời hạn; kết luận cần người có quyền",
    permissions: ["dashboard.read", "partner.read", "lead.read", "attribution.read", "order.read", "commission.read", "ledger.read", "risk.read", "risk.handle", "report.read", "audit.read"]
  },
  auditor: {
    label: "Kiểm soát nội bộ",
    description: "Xem lịch sử, quyền hiệu lực và nhật ký theo phạm vi; không sửa dữ liệu",
    permissions: ["dashboard.read", "partner.read", "order.read", "commission.read", "ledger.read", "statement.read", "payout.read", "audit.read", "acl.inspect", "report.read"]
  },
  tech_admin: {
    label: "Admin kỹ thuật",
    description: "Vận hành kết nối, inbox sự kiện, job; KHÔNG mặc định xem số tài khoản nhận tiền hay đổi hoa hồng",
    permissions: ["admin.integrations", "admin.ops", "admin.roles", "acl.inspect"]
  }
};

export function permissionsForRoles(roles: string[]): Set<Permission> {
  const s = new Set<Permission>();
  for (const r of roles) for (const p of ROLES[r]?.permissions ?? []) s.add(p);
  return s;
}

/** Ma trận quyền hiển thị ở M31 (đặc tả mục 17). */
export const PERMISSION_MATRIX: { action: string; label: string; partner: string; channel: string; ops_finance: string }[] = [
  { action: "view_orders", label: "Xem khách và đơn", partner: "Bản che, thuộc mình", channel: "Theo phạm vi CRM", ops_finance: "Theo nhiệm vụ và quyền" },
  { action: "create_referral", label: "Tạo link / referral", partner: "Membership hợp lệ", channel: "Theo uỷ quyền", ops_finance: "Không mặc định" },
  { action: "change_policy", label: "Đổi policy", partner: "Không", channel: "Đề xuất và mô phỏng", ops_finance: "Người có thẩm quyền duyệt riêng" },
  { action: "adjust_attribution", label: "Điều chỉnh attribution", partner: "Khiếu nại", channel: "Đề nghị, có nguồn", ops_finance: "Reviewer độc lập quyết định" },
  { action: "statement_batch", label: "Lập bảng kê và batch", partner: "Xem / phản hồi", channel: "Theo grant", ops_finance: "Maker chuẩn bị, checker duyệt" },
  { action: "payout_profile", label: "Đổi tài khoản nhận tiền", partner: "Đề nghị và xác thực", channel: "Không mặc định", ops_finance: "Xác minh độc lập, che dữ liệu" },
  { action: "dispatch", label: "Gửi chi", partner: "Không", channel: "Không mặc định", ops_finance: "Thẩm quyền riêng, App 05 thực thi" },
  { action: "export", label: "Xuất dữ liệu", partner: "Dữ liệu của mình", channel: "Grant export riêng", ops_finance: "Dữ liệu tối thiểu, audit tải" }
];

/** Hành động AI KHÔNG BAO GIỜ được tự thực thi (đặc tả mục 12, AC39). */
export const AI_FORBIDDEN_ACTIONS = ["change_attribution", "change_rate", "change_limit", "change_payout_account", "dispatch_payout", "approve", "post_ledger", "send_message"] as const;
