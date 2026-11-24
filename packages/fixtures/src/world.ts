/**
 * Xương sống dữ liệu minh hoạ DEMO-K: doanh nghiệp, đơn vị, người dùng, vai trò, chính sách phân loại, chính sách duyệt, kết nối, agent.
 * Toàn bộ là dữ liệu GIẢ ĐỊNH (is_demo), không phải nhân sự hay chính sách TAKI đã ban hành.
 */
import { scryptSync } from "node:crypto";
import { fold } from "@taki/domain";
import { AGENT_SALES, BETA, M, ORG, T, U } from "./ids";
import { vn, type Row } from "./util";

export const DEMO_PASSWORD = "Taki@2026demo";
/** Mã xác thực hai bước của bản demo (tài khoản bật MFA và thao tác cần xác thực lại). */
export const DEMO_MFA_CODE = "246810";

export function hashPassword(pw: string, salt = "taki-kos-demo"): string {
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
  { key: "lananh", full: "Nguyễn Lan Anh", short: "Lan Anh", email: "lananh@taki.demo", title: "Quản trị tri thức · Vận hành", org: ORG.ops, roles: ["employee", "editor", "knowledge_manager"], manager: "trung", color: "#1260E8", note: "Nhân vật chính: soạn SOP lead v2 (chờ trưởng Sales duyệt), chủ sở hữu KB-005, kiểm tra OCR, điều phối khoảng trống; không tự duyệt bản mình soạn" },
  { key: "hung", full: "Phạm Văn Hùng", short: "Hùng", email: "hung@taki.demo", title: "Trưởng bộ phận Sales", org: ORG.sales, roles: ["employee", "editor", "reviewer", "publisher"], manager: "trung", color: "#0E7C66", note: "Chủ sở hữu SOP lead (KB-002), người duyệt KB-002 v2, chủ sở hữu GAP-001" },
  { key: "minhanh", full: "Trần Minh Anh", short: "Minh Anh", email: "minhanh@taki.demo", title: "Nhân viên Sales", org: ORG.sales, roles: ["employee"], manager: "hung", color: "#7C3AED", note: "Chạy RUN-001, đợt đọc LR-001 (đã xác nhận, đạt); không có quyền tài liệu Nhân sự" },
  { key: "tuan", full: "Lê Anh Tuấn", short: "Tuấn", email: "tuan@taki.demo", title: "Nhân viên Sales", org: ORG.sales, roles: ["employee"], manager: "hung", color: "#B45309", note: "LR-001: đã xác nhận, đạt" },
  { key: "linh", full: "Đỗ Thuỳ Linh", short: "Linh", email: "linh@taki.demo", title: "Nhân viên Sales", org: ORG.sales, roles: ["employee"], manager: "hung", color: "#DB2777", note: "LR-001: đã xác nhận, chưa đạt bài kiểm tra" },
  { key: "khoa", full: "Vũ Minh Khoa", short: "Khoa", email: "khoa@taki.demo", title: "Nhân viên Sales", org: ORG.sales, roles: ["employee"], manager: "hung", color: "#0891B2", note: "LR-001: đã mở tài liệu nhưng CHƯA xác nhận (mở ≠ đã đọc)" },
  { key: "thao", full: "Ngô Phương Thảo", short: "Thảo", email: "thao@taki.demo", title: "Trưởng CSKH", org: ORG.cskh, roles: ["employee", "editor", "reviewer", "publisher"], manager: "trung", color: "#16A34A", note: "Người duyệt FAQ học viên (KB-009), chủ sở hữu chính sách khiếu nại scan (KB-007)" },
  { key: "mai", full: "Hoàng Thu Mai", short: "Mai", email: "mai@taki.demo", title: "Nhân viên CSKH", org: ORG.cskh, roles: ["employee", "editor"], manager: "thao", color: "#9333EA", note: "Tác giả FAQ học viên (KB-009)" },
  { key: "trang", full: "Bùi Thu Trang", short: "Trang", email: "trang@taki.demo", title: "Trưởng Nhân sự", org: ORG.hr, roles: ["employee", "editor", "reviewer", "publisher"], manager: "trung", color: "#EA580C", note: "Chủ sở hữu checklist onboarding (KB-003, mức Hạn chế)" },
  { key: "nam", full: "Đặng Hoàng Nam", short: "Nam", email: "nam@taki.demo", title: "Trưởng Marketing", org: ORG.marketing, roles: ["employee", "editor", "reviewer", "publisher"], manager: "trung", color: "#2563EB", note: "Chủ sở hữu hướng dẫn giọng thương hiệu (KB-004) và bản giọng cũ (KB-010, nháp)" },
  { key: "huong", full: "Lý Thu Hương", short: "Hương", email: "huong@taki.demo", title: "Pháp chế · Bảo vệ dữ liệu", org: ORG.legal, roles: ["employee", "editor", "reviewer", "publisher", "compliance"], manager: "trung", color: "#475569", note: "Chủ sở hữu quy định bảo mật thông tin khách hàng (KB-006); giữ pháp lý, yêu cầu xoá" },
  { key: "trung", full: "Nguyễn Quốc Trung", short: "Trung", email: "trung@taki.demo", title: "Giám đốc điều hành", org: ORG.leadership, roles: ["employee", "reviewer", "publisher", "dna_owner"], mfa: true, color: "#142B50", note: "Chủ sở hữu DNA (MFA): xác nhận tuyên bố DNA, quyết định mâu thuẫn và ngoại lệ ghi đè, kích hoạt gói agent" },
  { key: "huy", full: "Trịnh Quang Huy", short: "Huy", email: "huy@taki.demo", title: "Admin kỹ thuật", org: ORG.tech, roles: ["tech_admin"], mfa: true, color: "#64748B", note: "Vận hành kết nối, job, khôi phục; KHÔNG tự có quyền đọc nội dung" },
  { key: "hoa", full: "Phan Thị Hoa", short: "Hoa", email: "hoa@taki.demo", title: "Kiểm soát nội bộ", org: ORG.leadership, roles: ["employee", "auditor"], manager: "trung", color: "#A16207", note: "Xem nhật ký và quyền hiệu lực theo phạm vi; không sửa nội dung" }
];

export const DEMO_LOGINS = [
  ...PEOPLE.map((p) => ({ email: p.email, name: p.full, role: p.title, note: p.note })),
  { email: "thanh@beta.demo", name: "Tạ Văn Thành", role: "Nhân viên (doanh nghiệp Beta)", note: "Doanh nghiệp khác có mã tài liệu KB-001 trùng (kiểm thử cách ly tenant)" }
];

export function worldTables(): Record<string, Row[]> {
  const created = "2026-01-05T02:00:00.000Z";
  const hash = demoHash();
  const tenants: Row[] = [
    {
      id: T, name: "TAKI Demo", short_name: "Không gian TAKI", slug: "taki-demo", email_domain: "taki.demo", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true,
      settings: {
        business_timezone: "Asia/Ho_Chi_Minh", review_window_days: 14, max_file_mb: 20, ai_enabled: true,
        url_allowlist: ["docs.taki.demo", "kb.taki.demo"],
        // DNS mô phỏng (không gọi mạng): adapter thật phân giải và kiểm lại IP lúc kết nối
        demo_dns: { "docs.taki.demo": ["203.0.113.10"], "kb.taki.demo": ["203.0.113.11"], "intranet.taki.demo": ["10.20.0.5"], "rebind.taki.demo": ["127.0.0.1"] },
        offline_draft_policy: "notes_only"
      },
      created_at: created, version: 1
    },
    { id: BETA, name: "Beta Demo", short_name: "Không gian Beta", slug: "beta-demo", email_domain: "beta.demo", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true, settings: { review_window_days: 14, url_allowlist: [], demo_dns: {} }, created_at: created, version: 1 }
  ];
  const users: Row[] = [
    ...PEOPLE.map((p) => ({ id: U(p.key), name: p.full, email: p.email, status: "active", password_hash: hash, mfa_enabled: Boolean(p.mfa), is_service: false, created_at: created })),
    { id: U("thanh"), name: "Tạ Văn Thành", email: "thanh@beta.demo", status: "active", password_hash: hash, mfa_enabled: false, is_service: false, created_at: created }
  ];
  const org_units: Row[] = [
    { id: ORG.company, tenant_id: T, code: "CTY", name: "Toàn công ty", kind: "company", parent_id: null, lead_member_id: M("trung"), created_at: created },
    { id: ORG.leadership, tenant_id: T, code: "BGD", name: "Ban điều hành", kind: "department", parent_id: ORG.company, lead_member_id: M("trung"), created_at: created },
    { id: ORG.ops, tenant_id: T, code: "VH", name: "Vận hành", kind: "department", parent_id: ORG.company, lead_member_id: M("lananh"), created_at: created },
    { id: ORG.sales, tenant_id: T, code: "SALES", name: "Đội Sales", kind: "department", parent_id: ORG.company, lead_member_id: M("hung"), created_at: created },
    { id: ORG.hr, tenant_id: T, code: "NS", name: "Đội Nhân sự", kind: "department", parent_id: ORG.company, lead_member_id: M("trang"), created_at: created },
    { id: ORG.marketing, tenant_id: T, code: "MKT", name: "Marketing", kind: "department", parent_id: ORG.company, lead_member_id: M("nam"), created_at: created },
    { id: ORG.cskh, tenant_id: T, code: "CSKH", name: "Chăm sóc khách hàng", kind: "department", parent_id: ORG.company, lead_member_id: M("thao"), created_at: created },
    { id: ORG.legal, tenant_id: T, code: "PC", name: "Pháp chế", kind: "department", parent_id: ORG.company, lead_member_id: M("huong"), created_at: created },
    { id: ORG.tech, tenant_id: T, code: "KT", name: "Kỹ thuật", kind: "department", parent_id: ORG.company, lead_member_id: M("huy"), created_at: created },
    { id: "org_beta", tenant_id: BETA, code: "CTY", name: "Toàn công ty Beta", kind: "company", parent_id: null, lead_member_id: null, created_at: created }
  ];
  const members: Row[] = [
    ...PEOPLE.map((p) => ({ id: M(p.key), tenant_id: T, full_name: p.full, display_name: p.short, email: p.email, title: p.title, org_unit_id: p.org, manager_id: p.manager ? M(p.manager) : null, timezone: "Asia/Ho_Chi_Minh", avatar_color: p.color, status: "active", search_text: fold(`${p.full} ${p.short} ${p.email} ${p.title}`), created_at: created, version: 1 })),
    { id: M("thanh"), tenant_id: BETA, full_name: "Tạ Văn Thành", display_name: "Thành", email: "thanh@beta.demo", title: "Nhân viên", org_unit_id: "org_beta", manager_id: null, timezone: "Asia/Ho_Chi_Minh", avatar_color: "#1260E8", status: "active", search_text: fold("Tạ Văn Thành thanh@beta.demo"), created_at: created, version: 1 }
  ];
  const memberships: Row[] = [
    ...PEOPLE.map((p) => ({ id: `ms_${p.key}`, tenant_id: T, user_id: U(p.key), member_id: M(p.key), roles: p.roles, kind: "employee", status: "active", valid_from: "2026-01-05", valid_to: null, created_at: created, updated_at: created, version: 1 })),
    { id: "ms_thanh", tenant_id: BETA, user_id: U("thanh"), member_id: M("thanh"), roles: ["employee"], kind: "employee", status: "active", valid_from: "2026-01-05", valid_to: null, created_at: created, updated_at: created, version: 1 }
  ];
  const classification_policies: Row[] = [T, BETA].flatMap((tid) => [
    { tenant_id: tid, level: "public", label: "Công khai", rank: 0, ai_allowed: true, download_allowed: true, export_requires_grant: false, external_share_allowed: false, requires_document_grant: false, requires_member_grant: false, link_ttl_seconds: 600, offline_cache_allowed: true, retention_note: "Theo chính sách lưu giữ được phê duyệt; chỉ công bố sau kiểm tra thông tin và chủ sở hữu", policy_version: 1 },
    { tenant_id: tid, level: "internal", label: "Nội bộ", rank: 1, ai_allowed: true, download_allowed: true, export_requires_grant: true, external_share_allowed: false, requires_document_grant: false, requires_member_grant: false, link_ttl_seconds: 300, offline_cache_allowed: false, retention_note: "Theo chính sách lưu giữ được phê duyệt", policy_version: 1 },
    { tenant_id: tid, level: "restricted", label: "Hạn chế", rank: 2, ai_allowed: true, download_allowed: true, export_requires_grant: true, external_share_allowed: false, requires_document_grant: true, requires_member_grant: false, link_ttl_seconds: 120, offline_cache_allowed: false, retention_note: "Tải qua gateway kiểm quyền mỗi lần; không cache offline", policy_version: 1 },
    { tenant_id: tid, level: "secret", label: "Mật", rank: 3, ai_allowed: false, download_allowed: false, export_requires_grant: true, external_share_allowed: false, requires_document_grant: true, requires_member_grant: true, link_ttl_seconds: 60, offline_cache_allowed: false, retention_note: "Không đưa vào gói AI; chỉ xem trực tuyến theo grant chỉ đích danh", policy_version: 1 }
  ]);
  const approval_policies: Row[] = [
    { id: "apol_policy", tenant_id: T, document_type: "policy", require_separate_author: true, min_reviewers: 1, reviewer_roles: ["reviewer"], require_step_up: false, review_cycle_days: 180, review_block_when_overdue: false, material_change_requires_reread: true, policy_version: 1, description: "Chính sách: người duyệt khác tác giả, có grant review trên tài liệu", created_at: created },
    { id: "apol_sop", tenant_id: T, document_type: "sop", require_separate_author: true, min_reviewers: 1, reviewer_roles: ["reviewer"], require_step_up: false, review_cycle_days: 90, review_block_when_overdue: false, material_change_requires_reread: true, policy_version: 1, description: "SOP: người duyệt khác tác giả; đồ thị phải hợp lệ trước khi gửi duyệt", created_at: created },
    { id: "apol_dna", tenant_id: T, document_type: "dna", require_separate_author: true, min_reviewers: 1, reviewer_roles: ["reviewer", "dna_owner"], require_step_up: true, review_cycle_days: 180, review_block_when_overdue: false, material_change_requires_reread: true, policy_version: 1, description: "DNA: chủ sở hữu DNA xác nhận, cần xác thực lại", created_at: created },
    { id: "apol_checklist", tenant_id: T, document_type: "checklist", require_separate_author: true, min_reviewers: 1, reviewer_roles: ["reviewer"], require_step_up: false, review_cycle_days: 180, review_block_when_overdue: false, material_change_requires_reread: true, policy_version: 1, description: "Checklist: người duyệt khác tác giả", created_at: created },
    { id: "apol_knowledge", tenant_id: T, document_type: "knowledge", require_separate_author: false, min_reviewers: 1, reviewer_roles: ["reviewer"], require_step_up: false, review_cycle_days: 180, review_block_when_overdue: false, material_change_requires_reread: false, policy_version: 1, description: "Tri thức tham khảo: có grant review là duyệt được", created_at: created },
    { id: "apol_faq", tenant_id: T, document_type: "faq", require_separate_author: false, min_reviewers: 1, reviewer_roles: ["reviewer"], require_step_up: false, review_cycle_days: 120, review_block_when_overdue: false, material_change_requires_reread: false, policy_version: 1, description: "FAQ: có grant review là duyệt được", created_at: created }
  ];
  const acl_epochs: Row[] = [
    { tenant_id: T, epoch: 7, changed_at: vn("2026-11-20", "16:10"), reason: "Thu hồi KB-012" },
    { tenant_id: BETA, epoch: 1, changed_at: created, reason: null }
  ];
  const service_flags: Row[] = [T, BETA].flatMap((tid) => ["ai_retrieval", "connectors", "traffic", "exports"].map((key) => ({ tenant_id: tid, key, enabled: true, reason: null, changed_by: null, changed_at: null })));
  const integ = (kind: string, name: string, direction: string, purpose: string, extra: Partial<Row> = {}): Row => ({ id: `int_${kind}`, tenant_id: T, kind, name, direction, purpose, status: "not_connected", provider_name: null, secret_ref: null, sandbox_enabled: true, capabilities: {}, simulate: {}, watermark: null, last_success_at: null, last_error: null, owner_member_id: M("huy"), note: "Chưa kết nối thật. Bản demo dùng adapter mô phỏng trong ứng dụng; adapter thật phải kiểm tài liệu chính thức hiện hành của nhà cung cấp được chọn.", updated_at: created, version: 1, ...extra });
  const integrations: Row[] = [
    integ("drive", "Google Drive / SharePoint", "Đọc vào (chỉ đọc)", "Nguồn tài liệu đề xuất", { capabilities: { read: true, acl: true, revisions: true }, watermark: "r12" }),
    integ("web", "Trang web trong allowlist", "Đọc vào", "Nạp URL được phép (chặn IP nội bộ, kiểm chuyển hướng)", { capabilities: { fetch: true } }),
    integ("workspace", "Workspace", "Hai chiều", "Giao việc và xác nhận đọc (TaskRequested, ReadingAssigned, ReviewDue)", { capabilities: { create_task: true, lookup_task: true } }),
    integ("crm", "CRM / App 05", "Đọc vào + liên kết", "Liên kết nghiệp vụ: LeadAssigned chạy SOP, hồ sơ giao dịch theo quyền", { capabilities: { lead_assigned: true, activity_lookup: true } }),
    integ("people", "People", "Đọc vào", "Membership, đơn vị, thay đổi vai trò", { capabilities: { membership: true } }),
    integ("lms", "LMS", "Hai chiều", "Giao học và nhận kết quả đã xác thực", { sandbox_enabled: false, capabilities: {} }),
    integ("agent_runtime", "Agent Runtime", "Cung cấp", "Tra cứu gói tri thức theo principal", { capabilities: { retrieve: true } })
  ];
  const agents: Row[] = [
    { id: AGENT_SALES, tenant_id: T, key: "sales_assistant", name: "Trợ lý tư vấn Sales", purpose: "Tra cứu quy trình tư vấn và nguyên tắc sử dụng nguồn cho Đội Sales (chỉ đọc)", org_unit_id: ORG.sales, owner_member_id: M("hung"), allowed_tools: ["retrieve_knowledge"], status: "active", created_at: vn("2026-11-10", "09:00") }
  ];
  return { tenants, users, provider_accounts: PROVIDER_ACCOUNTS, org_units, members, memberships, classification_policies, approval_policies, acl_epochs, service_flags, integrations, agents };
}

/** Tài khoản nguồn sự kiện mô phỏng (CRM, Workspace, People, Drive) → doanh nghiệp. */
export const PROVIDER_ACCOUNTS: Row[] = [
  { provider: "crm", merchant_account: "CRM-TAKI", tenant_id: T, status: "active" },
  { provider: "workspace", merchant_account: "WS-TAKI", tenant_id: T, status: "active" },
  { provider: "people", merchant_account: "PEOPLE-TAKI", tenant_id: T, status: "active" },
  { provider: "drive", merchant_account: "DRIVE-TAKI", tenant_id: T, status: "active" }
];
