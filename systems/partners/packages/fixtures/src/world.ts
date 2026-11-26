/**
 * Xương sống dữ liệu minh hoạ DEMO-A: doanh nghiệp, đơn vị, nhân viên, tài khoản cổng đối tác, chính sách duyệt, kết nối.
 * Toàn bộ là dữ liệu GIẢ ĐỊNH (is_demo), không phải nhân sự, đối tác hay chính sách TAKI đã ban hành.
 */
import { scryptSync } from "node:crypto";
import { fold } from "@taki/domain";
import { BETA, M, ORG, P, PCODE, PM, PU, T, U } from "./ids";
import { type Row } from "./util";

export const DEMO_PASSWORD = "Taki@2026demo";
/** Mã xác thực hai bước của bản demo (tài khoản bật MFA và thao tác cần xác thực lại). */
export const DEMO_MFA_CODE = "246810";

export function hashPassword(pw: string, salt = "taki-pos-demo"): string {
  const N = 16384, r = 8, p = 1;
  const h = scryptSync(pw, salt, 32, { N, r, p }).toString("hex");
  return `scrypt$${N}$${r}$${p}$${salt}$${h}`;
}
let cachedHash: string | null = null;
function demoHash(): string {
  return (cachedHash ??= hashPassword(DEMO_PASSWORD));
}

export interface Person {
  key: string;
  full: string;
  short: string;
  email: string;
  title: string;
  org: string;
  roles: string[];
  mfa?: boolean;
  manager?: string;
  color: string;
  note: string;
}

export const PEOPLE: Person[] = [
  { key: "lananh", full: "Nguyễn Lan Anh", short: "Lan Anh", email: "lananh@taki.demo", title: "Quản lý đối tác", org: ORG.partner_channel, roles: ["channel_manager", "reconciler"], manager: "trung", color: "#1260E8", note: "Nhân vật chính: quản lý kênh đối tác, reviewer hồ sơ AP-001, người lập đợt chi PB-001 (không tự duyệt)" },
  { key: "hung", full: "Phạm Văn Hùng", short: "Hùng", email: "hung@taki.demo", title: "Trưởng kinh doanh", org: ORG.sales, roles: ["channel_manager"], manager: "trung", color: "#0E7C66", note: "Quản lý kênh thứ hai: thẩm định độc lập hồ sơ nhạy cảm, quyết định tranh chấp lead" },
  { key: "mai", full: "Hoàng Thu Mai", short: "Mai", email: "mai@taki.demo", title: "Vận hành đối soát", org: ORG.finance, roles: ["reconciler"], manager: "thao", color: "#9333EA", note: "Lập bảng kê và đợt chi (maker thứ hai)" },
  { key: "thao", full: "Ngô Phương Thảo", short: "Thảo", email: "thao@taki.demo", title: "Kế toán trưởng · Người duyệt chi", org: ORG.finance, roles: ["approver"], mfa: true, manager: "trung", color: "#16A34A", note: "Checker: duyệt điều chỉnh và lệnh chi theo hash, xác minh tài khoản nhận tiền (MFA)" },
  { key: "quang", full: "Trần Đức Quang", short: "Quang", email: "quang@taki.demo", title: "Chuyên viên tài chính", org: ORG.finance, roles: ["finance"], manager: "thao", color: "#B45309", note: "Gửi lệnh chi đã duyệt sang App 05 (mô phỏng) và đối chiếu trạng thái" },
  { key: "minhanh", full: "Trần Minh Anh", short: "Minh Anh", email: "minhanh@taki.demo", title: "Nhân viên Sales", org: ORG.sales, roles: ["sales"], manager: "hung", color: "#7C3AED", note: "Sales owner của khách được giới thiệu (khác đối tác được hưởng hoa hồng)" },
  { key: "khoa", full: "Vũ Minh Khoa", short: "Khoa", email: "khoa@taki.demo", title: "Kiểm soát rủi ro", org: ORG.risk, roles: ["risk_officer"], manager: "trung", color: "#0891B2", note: "Hồ sơ RISK-008: tín hiệu chưa phải kết luận" },
  { key: "trung", full: "Nguyễn Quốc Trung", short: "Trung", email: "trung@taki.demo", title: "Giám đốc điều hành", org: ORG.leadership, roles: ["owner"], mfa: true, color: "#142B50", note: "Chủ doanh nghiệp: duyệt chính sách hoa hồng (MFA)" },
  { key: "hoa", full: "Phan Thị Hoa", short: "Hoa", email: "hoa@taki.demo", title: "Kiểm soát nội bộ", org: ORG.leadership, roles: ["auditor"], manager: "trung", color: "#A16207", note: "Xem nhật ký và quyền hiệu lực; không sửa dữ liệu" },
  { key: "huy", full: "Trịnh Quang Huy", short: "Huy", email: "huy@taki.demo", title: "Admin kỹ thuật", org: ORG.tech, roles: ["tech_admin"], mfa: true, color: "#64748B", note: "Vận hành kết nối, inbox sự kiện; KHÔNG xem tài khoản nhận tiền hay đổi hoa hồng" }
];

/** Tài khoản cổng đối tác (members.kind = partner, phiên loại partner). */
export interface PartnerPerson {
  n: number;
  full: string;
  short: string;
  email: string;
  initials: string;
  color: string;
  note: string;
}

export const PARTNER_PEOPLE: PartnerPerson[] = [
  { n: 1, full: "Minh An", short: "Minh An", email: "minhan@doitac.demo", initials: "MA", color: "#1260E8", note: "P-001 Cộng tác viên: khả dụng 200.000 đ, đang giữ 300.000 đ, đã chi 800.000 đ" },
  { n: 2, full: "Công ty An Phát", short: "An Phát", email: "anphat@doitac.demo", initials: "AP", color: "#0E7C66", note: "P-002 Đối tác doanh nghiệp: O-004 hoàn một phần, khả dụng 600.000 đ" },
  { n: 3, full: "Thu Hà", short: "Thu Hà", email: "thuha@doitac.demo", initials: "TH", color: "#B45309", note: "P-003 Affiliate: O-005 đang giữ, O-006 chưa thu" },
  { n: 4, full: "Hoàng Nam", short: "Hoàng Nam", email: "hoangnam@doitac.demo", initials: "HN", color: "#7C3AED", note: "P-004 Affiliate: O-008 đang kiểm tra rủi ro, O-010 tranh chấp attribution" }
];

export const DEMO_LOGINS = [
  ...PEOPLE.map((p) => ({ email: p.email, name: p.full, role: p.title, note: p.note, audience: "staff" as const })),
  { email: "thanh@beta.demo", name: "Tạ Văn Thành", role: "Quản lý đối tác (doanh nghiệp Beta)", note: "Doanh nghiệp khác có mã đơn O-001 trùng (kiểm thử cách ly tenant)", audience: "staff" as const }
];

export const PARTNER_LOGINS = PARTNER_PEOPLE.map((p) => ({ email: p.email, name: p.full, role: PCODE(p.n), note: p.note, audience: "partner" as const }));

export function worldTables(): Record<string, Row[]> {
  const created = "2026-09-01T02:00:00.000Z";
  const hash = demoHash();
  const tenants: Row[] = [
    {
      id: T, name: "TAKI Demo", short_name: "Kênh đối tác", slug: "taki-demo", email_domain: "taki.demo", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true,
      settings: { business_timezone: "Asia/Ho_Chi_Minh", ai_enabled: true, max_file_mb: 5, partner_support_mime: ["image/png", "image/jpeg", "application/pdf", "text/plain"], link_domain: "go.example.test", offline_draft_policy: "low_sensitivity_only" },
      created_at: created, version: 1
    },
    { id: BETA, name: "Beta Demo", short_name: "Không gian Beta", slug: "beta-demo", email_domain: "beta.demo", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true, settings: { ai_enabled: true }, created_at: created, version: 1 }
  ];
  const users: Row[] = [
    ...PEOPLE.map((p) => ({ id: U(p.key), name: p.full, email: p.email, status: "active", password_hash: hash, mfa_enabled: Boolean(p.mfa), is_service: false, created_at: created })),
    ...PARTNER_PEOPLE.map((p) => ({ id: PU(p.n), name: p.full, email: p.email, status: "active", password_hash: hash, mfa_enabled: false, is_service: false, created_at: created })),
    { id: U("thanh"), name: "Tạ Văn Thành", email: "thanh@beta.demo", status: "active", password_hash: hash, mfa_enabled: false, is_service: false, created_at: created }
  ];
  const org_units: Row[] = [
    { id: ORG.company, tenant_id: T, code: "CTY", name: "Toàn công ty", kind: "company", parent_id: null, lead_member_id: M("trung"), created_at: created },
    { id: ORG.leadership, tenant_id: T, code: "BGD", name: "Ban điều hành", kind: "department", parent_id: ORG.company, lead_member_id: M("trung"), created_at: created },
    { id: ORG.partner_channel, tenant_id: T, code: "KDT", name: "Kênh đối tác", kind: "department", parent_id: ORG.company, lead_member_id: M("lananh"), created_at: created },
    { id: ORG.sales, tenant_id: T, code: "SALES", name: "Kinh doanh", kind: "department", parent_id: ORG.company, lead_member_id: M("hung"), created_at: created },
    { id: ORG.finance, tenant_id: T, code: "TC", name: "Tài chính · Đối soát", kind: "department", parent_id: ORG.company, lead_member_id: M("thao"), created_at: created },
    { id: ORG.risk, tenant_id: T, code: "RR", name: "Kiểm soát rủi ro", kind: "department", parent_id: ORG.company, lead_member_id: M("khoa"), created_at: created },
    { id: ORG.tech, tenant_id: T, code: "KT", name: "Kỹ thuật", kind: "department", parent_id: ORG.company, lead_member_id: M("huy"), created_at: created },
    { id: "org_beta", tenant_id: BETA, code: "CTY", name: "Toàn công ty Beta", kind: "company", parent_id: null, lead_member_id: null, created_at: created }
  ];
  const members: Row[] = [
    ...PEOPLE.map((p) => ({ id: M(p.key), tenant_id: T, full_name: p.full, display_name: p.short, email: p.email, title: p.title, org_unit_id: p.org, manager_id: p.manager ? M(p.manager) : null, timezone: "Asia/Ho_Chi_Minh", avatar_color: p.color, kind: "employee", partner_id: null, status: "active", search_text: fold(`${p.full} ${p.short} ${p.email} ${p.title}`), created_at: created, version: 1 })),
    ...PARTNER_PEOPLE.map((p) => ({ id: PM(p.n), tenant_id: T, full_name: p.full, display_name: p.short, email: p.email, title: `Đối tác ${PCODE(p.n)}`, org_unit_id: null, manager_id: null, timezone: "Asia/Ho_Chi_Minh", avatar_color: p.color, kind: "partner", partner_id: P(p.n), status: "active", search_text: fold(`${p.full} ${PCODE(p.n)}`), created_at: created, version: 1 })),
    { id: M("thanh"), tenant_id: BETA, full_name: "Tạ Văn Thành", display_name: "Thành", email: "thanh@beta.demo", title: "Quản lý đối tác", org_unit_id: "org_beta", manager_id: null, timezone: "Asia/Ho_Chi_Minh", avatar_color: "#1260E8", kind: "employee", partner_id: null, status: "active", search_text: fold("Tạ Văn Thành thanh@beta.demo"), created_at: created, version: 1 }
  ];
  const memberships: Row[] = [
    ...PEOPLE.map((p) => ({ id: `ms_${p.key}`, tenant_id: T, user_id: U(p.key), member_id: M(p.key), roles: p.roles, kind: "employee", status: "active", valid_from: "2026-09-01", valid_to: null, created_at: created, updated_at: created, version: 1 })),
    ...PARTNER_PEOPLE.map((p) => ({ id: `ms_p${String(p.n).padStart(3, "0")}`, tenant_id: T, user_id: PU(p.n), member_id: PM(p.n), roles: ["partner"], kind: "partner", status: "active", valid_from: "2026-09-01", valid_to: null, created_at: created, updated_at: created, version: 1 })),
    { id: "ms_thanh", tenant_id: BETA, user_id: U("thanh"), member_id: M("thanh"), roles: ["channel_manager", "reconciler"], kind: "employee", status: "active", valid_from: "2026-09-01", valid_to: null, created_at: created, updated_at: created, version: 1 }
  ];
  const ap = (id: string, object_type: string, approver_roles: string[], description: string, extra: Partial<Row> = {}): Row => ({ id, tenant_id: T, object_type, require_separate_maker: true, approver_roles, require_step_up: false, sensitive_only: false, policy_version: 1, description, created_at: created, ...extra });
  const approval_policies: Row[] = [
    ap("apol_application", "application", ["channel_manager"], "Hồ sơ đăng ký: người lập không tự duyệt hồ sơ nhạy cảm (đối tác doanh nghiệp hoặc có cờ nhạy cảm)", { sensitive_only: true }),
    ap("apol_policy", "policy_version", ["owner"], "Chính sách hoa hồng: chủ doanh nghiệp duyệt riêng, người đề xuất không tự duyệt, cần xác thực lại", { require_step_up: true }),
    ap("apol_adjustment", "adjustment", ["approver"], "Điều chỉnh hoa hồng: maker/checker, bút toán bù có nguồn"),
    ap("apol_batch", "payout_batch", ["approver"], "Lệnh chi: duyệt đúng hash; người lập không tự duyệt; thay dữ liệu trọng yếu làm approval cũ vô hiệu", { require_step_up: true }),
    ap("apol_profile", "payout_profile", ["approver"], "Tài khoản nhận tiền: xác minh độc lập; người đề nghị không tự duyệt", { require_step_up: true })
  ];
  const acl_epochs: Row[] = [
    { tenant_id: T, epoch: 3, changed_at: "2026-11-20T09:00:00.000Z", reason: "Cập nhật phân quyền kênh đối tác" },
    { tenant_id: BETA, epoch: 1, changed_at: created, reason: null }
  ];
  const service_flags: Row[] = [T, BETA].flatMap((tid) => ["ai_assistant", "connectors", "traffic", "exports", "payout_dispatch"].map((key) => ({ tenant_id: tid, key, enabled: true, reason: null, changed_by: null, changed_at: null })));
  const integ = (kind: string, name: string, direction: string, purpose: string, extra: Partial<Row> = {}): Row => ({ id: `int_${kind}`, tenant_id: T, kind, name, direction, purpose, status: "not_connected", provider_name: null, secret_ref: null, sandbox_enabled: true, capabilities: {}, simulate: {}, watermark: null, last_success_at: null, last_error: null, owner_member_id: M("huy"), note: "Chưa kết nối thật. Bản demo dùng adapter mô phỏng trong ứng dụng; adapter thật phải theo hợp đồng sự kiện đã ánh xạ với hệ thống thực tế.", updated_at: created, version: 1, ...extra });
  const integrations: Row[] = [
    integ("crm", "CRM", "Hai chiều", "Lead, khách, cơ hội; kiểm tra trùng và phân công sales (LeadAccepted, LeadRejected, CustomerMerged)", { capabilities: { lead_check: true, lead_accepted: true } }),
    integ("app05", "App 05", "Hai chiều", "Đơn, thu, hoàn, chi (OrderConfirmed, ReceiptReconciled, RefundConfirmed, PayoutStatusChanged; nhận PayoutRequested)", { capabilities: { payout_request: true, payout_lookup: true, source_events: true } }),
    integ("app06", "App 06", "Đọc vào", "Nội dung và SOP đã duyệt cho kho tài nguyên bán hàng", { capabilities: { assets: true } }),
    integ("workspace", "Workspace", "Gửi ra", "Việc và thông báo cho người xử lý", { capabilities: { create_task: true } }),
    integ("people", "People / SSO", "Đọc vào", "Danh tính, vai trò, uỷ quyền", { sandbox_enabled: false, capabilities: {} })
  ];
  return { tenants, users, provider_accounts: PROVIDER_ACCOUNTS, org_units, members, memberships, approval_policies, acl_epochs, service_flags, integrations };
}

/** Tài khoản nguồn sự kiện mô phỏng → doanh nghiệp. */
export const PROVIDER_ACCOUNTS: Row[] = [
  { provider: "crm", merchant_account: "CRM-TAKI", tenant_id: T, status: "active" },
  { provider: "app05", merchant_account: "APP05-TAKI", tenant_id: T, status: "active" },
  { provider: "app05", merchant_account: "APP05-BETA", tenant_id: BETA, status: "active" }
];
