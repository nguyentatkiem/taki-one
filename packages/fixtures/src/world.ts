/**
 * Xương sống dữ liệu minh hoạ: doanh nghiệp, pháp nhân, đội, người dùng, vai trò, chính sách duyệt, số chứng từ, kết nối, agent.
 * Toàn bộ là dữ liệu GIẢ ĐỊNH (is_demo), không phải nhân sự, khách hàng hay tài khoản thật của TAKI.
 */
import { scryptSync } from "node:crypto";
import { fold } from "@taki/domain";
import { BETA, LE, M, T, TEAM, U } from "./ids";
import { vn, type Row } from "./util";

export const DEMO_PASSWORD = "Taki@2026demo";
/** Mã xác thực hai bước của bản demo (tài khoản bật MFA và thao tác cần xác thực lại). */
export const DEMO_MFA_CODE = "246810";

export function hashPassword(pw: string, salt = "taki-ocp-demo"): string {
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
  team: string;
  roles: string[];
  mfa?: boolean;
  manager?: string;
  legal_entity_ids?: string[] | null;
  color: string;
  note: string;
}

export const PEOPLE: Person[] = [
  { key: "lananh", full: "Nguyễn Lan Anh", short: "Lan Anh", email: "lananh@taki.demo", title: "Trưởng phòng Tài chính", team: TEAM.finance, roles: ["finance_lead"], manager: "trung", color: "#1260E8", note: "Nhân vật chính: duyệt lịch thu, hoàn, phân bổ; không thực hiện lệnh hoàn do mình duyệt" },
  { key: "thuha", full: "Trần Thu Hà", short: "Thu Hà", email: "thuha@taki.demo", title: "Chuyên viên Tài chính", team: TEAM.finance, roles: ["finance"], manager: "lananh", color: "#0E7C86", note: "Ghi nhận, xác nhận khoản thu theo bằng chứng, phân bổ, thực hiện hoàn sau duyệt" },
  { key: "minhanh", full: "Nguyễn Minh Anh", short: "Minh Anh", email: "minhanh@taki.demo", title: "Sales doanh nghiệp", team: TEAM.b2b, roles: ["sales"], manager: "hung", color: "#7A4CC2", note: "Phụ trách DH-201 Minh An, DH-202 Bình Minh; không xác nhận tiền" },
  { key: "tuan", full: "Lê Quốc Tuấn", short: "Quốc Tuấn", email: "tuan@taki.demo", title: "Sales doanh nghiệp", team: TEAM.b2b, roles: ["sales"], manager: "hung", color: "#B86B08", note: "Phụ trách DH-203 An Phát, DH-204 Đại Việt" },
  { key: "hung", full: "Đỗ Đức Hùng", short: "Đức Hùng", email: "hung@taki.demo", title: "Trưởng nhóm Sales B2B", team: TEAM.b2b, roles: ["sales_manager"], manager: "trung", color: "#16835C", note: "Xác nhận đơn, duyệt thay đổi thương mại trong đội" },
  { key: "hoa", full: "Vũ Thanh Hoa", short: "Thanh Hoa", email: "hoa@taki.demo", title: "Sales khoá học", team: TEAM.b2c, roles: ["sales"], manager: "hung", legal_entity_ids: [LE.edu], color: "#C23C49", note: "Pháp nhân Đào tạo; phụ trách tình huống DH-205" },
  { key: "huong", full: "Phạm Thanh Hương", short: "Thanh Hương", email: "huong@taki.demo", title: "Pháp chế", team: TEAM.legal, roles: ["legal"], manager: "trung", color: "#5B4BD6", note: "Duyệt mẫu và nội dung hợp đồng, thiết lập ký, kiểm tra bằng chứng" },
  { key: "trung", full: "Phạm Đức Trung", short: "Đức Trung", email: "trung@taki.demo", title: "Giám đốc điều hành", team: TEAM.board, roles: ["director"], mfa: true, color: "#142B50", note: "Có MFA; duyệt theo hạn mức, đổi tài khoản nhận; không xác nhận giao dịch ngân hàng" },
  { key: "ngoc", full: "Hoàng Bảo Ngọc", short: "Bảo Ngọc", email: "ngoc@taki.demo", title: "Kế toán", team: TEAM.finance, roles: ["accountant"], manager: "lananh", legal_entity_ids: [LE.taki], color: "#0B4CC0", note: "Chỉ pháp nhân TAKI Demo; hoá đơn, thuế" },
  { key: "my", full: "Lê Thị My", short: "Thị My", email: "my@taki.demo", title: "Vận hành / CSKH", team: TEAM.ops, roles: ["operations"], manager: "trung", color: "#16835C", note: "Bàn giao theo cổng; không xem tài khoản ngân hàng đầy đủ" },
  { key: "huy", full: "Bùi Quang Huy", short: "Quang Huy", email: "huy@taki.demo", title: "Quản trị kỹ thuật", team: TEAM.tech, roles: ["tech_admin"], mfa: true, manager: "trung", color: "#5D6B82", note: "Có MFA; quản lý kết nối, nhật ký; không có quyền tiền hay đọc tài liệu" }
];

export const DEMO_LOGINS = [
  ...PEOPLE.map((p) => ({ email: p.email, name: p.full, role: p.title, note: p.note })),
  { email: "thanh@beta.demo", name: "Nguyễn Văn Thành", role: "Trưởng tài chính (doanh nghiệp Beta)", note: "Kiểm thử cách ly doanh nghiệp" }
];

/** Khách hàng đăng nhập cổng khách bằng magic link (demo: lấy link ở trang đăng nhập cổng khách). */
export const PORTAL_LOGINS = [
  { email: "binh@binhminh.demo", name: "Lê Hoàng Bình", customer: "Công ty Bình Minh", note: "Người mua + người trả tiền DH-202" },
  { email: "viet@daiviet.demo", name: "Ngô Văn Việt", customer: "Công ty Đại Việt", note: "Người mua DH-204" },
  { email: "hocvien@khach.demo", name: "Học viên K.", customer: "Khách lẻ B2C (tình huống)", note: "Người học DH-205 (fixture riêng)" }
];

export function worldTables(): Record<string, Row[]> {
  const created = vn("2026-01-05");
  const tenants: Row[] = [
    {
      id: T, name: "TAKI Demo (dữ liệu mô phỏng)", short_name: "TAKI Demo", slug: "taki", email_domain: "taki.demo", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true,
      settings: {
        business_timezone: "Asia/Ho_Chi_Minh",
        mfa_required: false,
        deposit_before_signing_allowed: false,
        payment_request_validity_days: 7,
        reconcile_tolerance: "0",
        ai_enabled: true,
        ai_daily_quota_per_user: 30,
        accounting_revenue_source: null,
        retention_note: "Thời hạn lưu trữ, legal hold do chủ quy trình cấu hình; bản demo không hardcode số năm",
        data_scope_note: "Bộ DEMO-A dùng cho dashboard; RF-205, GATE-001 là fixture tình huống riêng"
      },
      created_at: created, version: 1
    },
    { id: BETA, name: "Công ty Beta (kiểm thử cách ly)", short_name: "Beta", slug: "beta", email_domain: "beta.demo", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true, settings: { business_timezone: "Asia/Ho_Chi_Minh", ai_enabled: false }, created_at: created, version: 1 }
  ];
  const hash = demoHash();
  const users: Row[] = [
    ...PEOPLE.map((p) => ({ id: U(p.key), name: p.full, email: p.email, status: "active", password_hash: hash, mfa_enabled: Boolean(p.mfa), is_service: false, created_at: created })),
    { id: "usr_beta_thanh", name: "Nguyễn Văn Thành", email: "thanh@beta.demo", status: "active", password_hash: hash, mfa_enabled: false, is_service: false, created_at: created }
  ];
  const legal_entities: Row[] = [
    { id: LE.taki, tenant_id: T, code: "TAKI", name: "TAKI Demo (pháp nhân bán minh hoạ)", short_name: "TAKI Demo", tax_code: null, address: "Địa chỉ minh hoạ", currency: "VND", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true, created_at: created },
    { id: LE.edu, tenant_id: T, code: "EDU", name: "TAKI Demo Đào tạo (pháp nhân minh hoạ)", short_name: "TAKI Demo Đào tạo", tax_code: null, address: "Địa chỉ minh hoạ", currency: "VND", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true, created_at: created },
    { id: LE.beta, tenant_id: BETA, code: "BETA", name: "Công ty Beta", short_name: "Beta", tax_code: null, address: null, currency: "VND", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true, created_at: created }
  ];
  const teams: Row[] = [
    { id: TEAM.b2b, tenant_id: T, name: "Sales B2B", kind: "sales", lead_member_id: M("hung") },
    { id: TEAM.b2c, tenant_id: T, name: "Sales khoá học", kind: "sales", lead_member_id: M("hung") },
    { id: TEAM.finance, tenant_id: T, name: "Tài chính - Kế toán", kind: "finance", lead_member_id: M("lananh") },
    { id: TEAM.legal, tenant_id: T, name: "Pháp chế", kind: "legal", lead_member_id: M("huong") },
    { id: TEAM.ops, tenant_id: T, name: "Vận hành / CSKH", kind: "operations", lead_member_id: M("my") },
    { id: TEAM.board, tenant_id: T, name: "Ban giám đốc", kind: "board", lead_member_id: M("trung") },
    { id: TEAM.tech, tenant_id: T, name: "Kỹ thuật", kind: "tech", lead_member_id: M("huy") },
    { id: "team_beta_fin", tenant_id: BETA, name: "Tài chính Beta", kind: "finance", lead_member_id: "mem_beta_thanh" }
  ];
  const members: Row[] = [
    ...PEOPLE.map((p) => ({
      id: M(p.key), tenant_id: T, full_name: p.full, display_name: p.short, email: p.email, title: p.title, team_id: p.team, manager_id: p.manager ? M(p.manager) : null,
      timezone: "Asia/Ho_Chi_Minh", avatar_color: p.color, status: "active", legal_entity_ids: p.legal_entity_ids ?? null, search_text: fold(`${p.full} ${p.short} ${p.email} ${p.title}`), created_at: created, version: 1
    })),
    { id: "mem_beta_thanh", tenant_id: BETA, full_name: "Nguyễn Văn Thành", display_name: "Văn Thành", email: "thanh@beta.demo", title: "Trưởng tài chính", team_id: "team_beta_fin", manager_id: null, timezone: "Asia/Ho_Chi_Minh", avatar_color: "#16835C", status: "active", legal_entity_ids: null, search_text: fold("Nguyễn Văn Thành"), created_at: created, version: 1 }
  ];
  const memberships: Row[] = [
    ...PEOPLE.map((p) => ({ id: `ms_${p.key}`, tenant_id: T, user_id: U(p.key), member_id: M(p.key), roles: p.roles, kind: "employee", status: "active", valid_from: "2026-01-05", valid_to: null, created_at: created, updated_at: created, version: 1 })),
    { id: "ms_beta_thanh", tenant_id: BETA, user_id: "usr_beta_thanh", member_id: "mem_beta_thanh", roles: ["finance_lead"], kind: "employee", status: "active", valid_from: "2026-01-05", valid_to: null, created_at: created, updated_at: created, version: 1 }
  ];

  const eff = "2026-11-01";
  const pol = (id: string, object_type: string, roles: string[], description: string, extra: Partial<Row> = {}): Row => ({ id, tenant_id: T, policy_set_version: 3, status: "active", object_type, legal_entity_id: null, min_amount: null, max_amount: null, approver_roles: roles, require_step_up: false, allow_self: false, separate_executor: false, description, effective_from: eff, created_by: M("trung"), approved_by: M("trung"), created_at: vn("2026-10-28"), ...extra });
  const approval_policies: Row[] = [
    pol("pol_order_confirm", "order_confirm", ["sales_manager", "finance_lead"], "Xác nhận đơn: trưởng nhóm Sales hoặc trưởng tài chính; người lập không tự xác nhận"),
    pol("pol_adj_small", "order_adjustment", ["finance_lead"], "Điều chỉnh nghĩa vụ đến 50 triệu: trưởng tài chính", { max_amount: "50000000" }),
    pol("pol_adj_large", "order_adjustment", ["director"], "Điều chỉnh nghĩa vụ trên 50 triệu: giám đốc", { min_amount: "50000000" }),
    pol("pol_schedule", "schedule_version", ["finance_lead"], "Lịch thu mới: trưởng tài chính; tổng đợt phải bằng nghĩa vụ"),
    pol("pol_allocation", "allocation", ["finance_lead"], "Phân bổ do người không có quyền ghi trực tiếp đề xuất, hoặc chuyển phân bổ: trưởng tài chính"),
    pol("pol_refund_small", "refund_request", ["finance_lead"], "Hoàn đến 10 triệu: trưởng tài chính duyệt có MFA; người khác thực hiện", { max_amount: "10000000", require_step_up: true, separate_executor: true }),
    pol("pol_refund_large", "refund_request", ["director"], "Hoàn trên 10 triệu: giám đốc duyệt có MFA; tài chính thực hiện", { min_amount: "10000000", require_step_up: true, separate_executor: true }),
    pol("pol_contract", "contract_version", ["legal"], "Nội dung hợp đồng/phụ lục: pháp chế hoặc người được uỷ quyền"),
    pol("pol_template", "template_version", ["legal", "director"], "Phiên bản mẫu hợp đồng: pháp chế (khác người soạn) hoặc giám đốc"),
    pol("pol_bank", "receiving_account_version", ["director"], "Tài khoản nhận: xác minh độc lập + giám đốc duyệt có MFA", { require_step_up: true }),
    pol("pol_reminder", "reminder", ["finance_lead"], "Nhắc thu: trưởng tài chính duyệt nội dung, kênh, tần suất"),
    pol("pol_recon", "reconciliation", ["finance_lead"], "Phiên đối soát: trưởng tài chính duyệt (khác người lập)"),
    pol("pol_exception", "policy_exception", ["director"], "Ngoại lệ chính sách (thu cọc trước ký, kiêm nhiệm): giám đốc, có audit", { require_step_up: true }),
    pol("pol_policy", "policy_change", ["director"], "Đổi quy tắc phê duyệt/phân quyền: giám đốc duyệt có MFA", { require_step_up: true })
  ];
  const delegations: Row[] = [
    { id: "dlg_huong_trung", tenant_id: T, from_member_id: M("huong"), to_member_id: M("trung"), object_types: ["contract_version"], legal_entity_id: LE.taki, max_amount: "100000000", starts_at: vn("2026-11-01", "00:00"), ends_at: vn("2026-11-08", "23:59"), reason: "Pháp chế nghỉ phép (đã kết thúc)", status: "active", created_by: M("huong"), created_at: vn("2026-10-30") }
  ];
  const seq = (le: string, doc: string, prefix: string, next: number): Row => ({ tenant_id: T, legal_entity_id: le, doc_type: doc, prefix, next_value: next });
  const doc_sequences: Row[] = [
    seq(LE.taki, "order", "DH-", 206), seq(LE.edu, "order", "DHE-", 1),
    seq(LE.taki, "contract", "HD-", 205), seq(LE.edu, "contract", "HDE-", 1),
    seq(LE.taki, "receipt", "TX-", 7), seq(LE.edu, "receipt", "TXE-", 1),
    seq(LE.taki, "refund", "RF-", 206), seq(LE.edu, "refund", "RFE-", 1),
    seq(LE.taki, "approval", "AP-", 306), seq(LE.edu, "approval", "AP-E", 1),
    seq(LE.taki, "dispute", "DS-", 203), seq(LE.taki, "exception", "EX-", 5), seq(LE.edu, "exception", "EXE-", 1),
    seq(LE.taki, "import", "BATCH-", 8), seq(LE.taki, "reconciliation", "REC-", 3), seq(LE.edu, "reconciliation", "RECE-", 2),
    seq(LE.taki, "allocation", "AL-", 6), seq(LE.edu, "allocation", "ALE-", 2), seq(LE.taki, "reminder", "RM-", 4),
    seq(LE.taki, "invoice", "INVREQ-", 204), seq(LE.taki, "fulfillment", "OPS-", 204), seq(LE.edu, "fulfillment", "LMS-", 206), seq(LE.taki, "envelope", "ENV-", 205), seq(LE.taki, "template", "TPL-", 5),
    // Mã con theo đơn (PR-201-03, ADJ-201-02, PL-201-02): tiếp nối mã đã có trong dữ liệu minh hoạ
    seq(LE.taki, "PR:DH-201", "PR-201-", 3), seq(LE.taki, "PR:DH-202", "PR-202-", 2), seq(LE.taki, "PR:DH-203", "PR-203-", 2), seq(LE.taki, "PR:DH-204", "PR-204-", 2), seq(LE.edu, "PR:DH-205", "PR-205-", 2),
    seq(LE.taki, "ADJ:DH-201", "ADJ-201-", 2), seq(LE.taki, "PL:DH-201", "PL-201-", 2)
  ];
  const now = vn("2026-11-23", "08:00");
  const integ = (id: string, kind: string, name: string, mapping: string, note: string, caps: Record<string, unknown> = {}): Row => ({ id, tenant_id: T, kind, name, status: "not_connected", mapping_status: mapping, provider_name: null, secret_ref: null, sandbox_enabled: true, capabilities: caps, simulate: {}, last_sync_at: null, last_error: null, owner_member_id: M("huy"), note, updated_at: now, version: 1 });
  const integrations: Row[] = [
    integ("int_crm", "crm", "CRM TAKI", "designed", "Mapping cơ hội thắng/báo giá đã thiết kế; đang đọc nguồn CRM mô phỏng trong app", { opportunity_won: true, quote_snapshot: true, aggregate_version: true }),
    integ("int_workspace", "workspace", "TAKI Workspace", "designed", "Thông báo và việc gửi qua Workspace khi kết nối; hiện chỉ thông báo trong app"),
    integ("int_people", "people", "People OS", "designed", "Danh tính, trạng thái nhân sự; hiện dùng danh sách thành viên trong app"),
    integ("int_bank", "bank", "Ngân hàng / sao kê", "pending_provider", "Chờ chọn nhà cung cấp; nhập sao kê tệp CSV và webhook mô phỏng", { statement_import: true, webhook: true, query_transaction: true }),
    integ("int_gateway", "gateway", "Cổng thu", "pending_provider", "Chờ chọn nhà cung cấp; tình huống GATE-001 là fixture riêng", { webhook: true, payout_report: true, refund: true }),
    integ("int_esign", "esign", "Chữ ký điện tử", "pending_config", "Chờ cấu hình; môi trường ký mô phỏng không có giá trị pháp lý", { methods: ["e_acceptance", "e_signature"], lookup_by_request_key: true }),
    integ("int_invoice", "invoice", "Hoá đơn điện tử", "pending_mapping", "Chờ mapping; trạng thái phát hành chỉ hiển thị chính thức khi có nguồn có thẩm quyền", { lookup_by_request_key: true }),
    integ("int_accounting", "accounting", "Kế toán / sổ cái", "pending_mapping", "Doanh thu kế toán hiển thị Chưa kết nối cho tới khi có nguồn"),
    integ("int_lms", "lms", "LMS / vận hành", "pending_config", "Chờ cấu hình; bàn giao mô phỏng, phản hồi external_id", { lookup_by_request_key: true })
  ];
  const agent = (key: string, name: string, owner: string, sources: string[], tools: string[], triggers: string[], stops: string[]): Row => ({ id: `agt_${key}`, tenant_id: T, key, name, owner_member_id: M(owner), prompt_version: "v1.0-demo", model: "taki-demo-rules-1", sources, tools, triggers, quota_runs_per_day: 200, money_limit: null, output_schema: "zAiOutput@1.0", stop_conditions: stops, status: "active", created_at: created, version: 1 });
  const ai_agents: Row[] = [
    agent("order_check", "Agent kiểm tra đơn", "hung", ["orders", "order_lines", "crm_opportunities"], ["read_order", "read_quote"], ["order.draft_saved", "manual"], ["thiếu quyền đọc đơn", "nguồn CRM không truy được"]),
    agent("contract_compare", "Agent so sánh hợp đồng", "huong", ["contract_versions", "template_versions"], ["read_contract", "read_template"], ["contract.submitted", "manual"], ["mẫu chưa được duyệt", "tài liệu chứa chỉ dẫn lạ"]),
    agent("reconcile_suggest", "Agent gợi ý đối soát", "lananh", ["provider_transactions", "receipts", "payment_requests"], ["read_transactions", "read_requests"], ["statement.imported", "manual"], ["thiếu mã tham chiếu và số tiền không khớp"]),
    agent("collections", "Agent thu nợ", "lananh", ["installments", "allocations", "disputes", "reminders"], ["read_ledger", "draft_reminder"], ["daily_08_00", "manual"], ["đơn có tranh chấp", "khách đã trả đủ"]),
    agent("handoff_check", "Agent kiểm tra bàn giao", "my", ["orders", "contracts", "allocations", "fulfillment_requests"], ["read_gates"], ["payment.balance_changed", "manual"], ["cổng chưa đạt"]),
    agent("assistant", "Trợ lý giao dịch", "lananh", ["orders", "contracts", "receipts", "allocations", "refunds", "installments"], ["read_order", "read_ledger", "read_contract", "draft_reminder", "draft_note"], ["manual"], ["câu hỏi ngoài quyền", "dữ liệu thiếu"])
  ];
  const reminder_policies: Row[] = [
    { id: "rmp_v1", tenant_id: T, version: 1, status: "active", channels: ["email"], max_per_week: 2, min_days_between: 3, stop_on_dispute: true, stop_on_paid: true, quiet_hours: "21:00-08:00", auto_enabled: false, approved_by: M("lananh"), created_at: vn("2026-11-01") }
  ];
  const provider_accounts: Row[] = [
    { provider: "bank_demo", merchant_account: "BANK-DEMO-TAKI", tenant_id: T, legal_entity_id: LE.taki, receiving_account_id: "racc_bank_demo", status: "active" },
    { provider: "bank_demo", merchant_account: "BANK-DEMO-EDU", tenant_id: T, legal_entity_id: LE.edu, receiving_account_id: "racc_edu_demo", status: "active" },
    { provider: "gateway_demo", merchant_account: "GATE-DEMO-EDU", tenant_id: T, legal_entity_id: LE.edu, receiving_account_id: "racc_edu_demo", status: "active" },
    { provider: "esign_sandbox", merchant_account: "ESIGN-TAKI", tenant_id: T, legal_entity_id: LE.taki, receiving_account_id: null, status: "active" },
    { provider: "invoice_sandbox", merchant_account: "INVOICE-TAKI", tenant_id: T, legal_entity_id: LE.taki, receiving_account_id: null, status: "active" },
    { provider: "lms_sandbox", merchant_account: "LMS-TAKI", tenant_id: T, legal_entity_id: LE.taki, receiving_account_id: null, status: "active" },
    { provider: "crm", merchant_account: "CRM-TAKI", tenant_id: T, legal_entity_id: LE.taki, receiving_account_id: null, status: "active" }
  ];
  return { tenants, users, legal_entities, teams, members, memberships, approval_policies, delegations, doc_sequences, integrations, ai_agents, reminder_policies, provider_accounts };
}
