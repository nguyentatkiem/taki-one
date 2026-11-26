/**
 * Xương sống dữ liệu mô phỏng TAKI CRM & SALES OS: doanh nghiệp, tài khoản, đội, nhân viên, sản phẩm/giá, pipeline,
 * khách hàng, lead, cơ hội, báo giá (ví dụ xuyên suốt đặc tả mục 3: Công ty Minh An, OPP-102, Q-102 v3 giảm 10% chờ duyệt).
 * Toàn bộ tên, số liệu, giá, chính sách là GIẢ LẬP để thiết kế và kiểm thử; không phải khách hàng, bảng giá hay số liệu thật của TAKI.
 * Module nhóm (modules/gN.ts) bổ sung hoạt động, hộp thư, đơn hàng, thanh toán, báo cáo, AI…
 */
import { scryptSync } from "node:crypto";
import { addBusinessMinutes, calculateQuote, DEFAULT_CALENDAR, DEFAULT_SCORE_RULES, fold, leadFacts, LEAD_FACT_LABELS, normalizeEmail, normalizePhone, scoreLead, type QuoteLineInput, type WorkCalendar } from "@taki/domain";
import { quoteContentHash } from "@taki/domain/quote-hash";
import { vn, type Row } from "./util";
import { ACC, APR, BETA, CLO, CMP, CON, CUS, INT, LEAD, M, OPP, PL, PRD, QUO, QV, RR, STG, T, TEAM } from "./ids";

/** Mật khẩu chung của mọi tài khoản mô phỏng (chỉ APP_MODE=demo); hiển thị trên trang đăng nhập bản demo. */
export const DEMO_PASSWORD = "Taki@2026demo";
/** Mã xác thực hai bước của bản demo (tài khoản bật MFA và thao tác cần xác thực lại). */
export const DEMO_MFA_CODE = "246810";

export function hashPassword(pw: string, salt = "taki-crm-demo"): string {
  const N = 16384, r = 8, p = 1;
  const h = scryptSync(pw, salt, 32, { N, r, p }).toString("hex");
  return `scrypt$${N}$${r}$${p}$${salt}$${h}`;
}
let cachedHash: string | null = null;
const demoHash = () => (cachedHash ??= hashPassword(DEMO_PASSWORD));

const CREATED = vn("2025-01-06");

export const CALENDAR: WorkCalendar = { ...DEFAULT_CALENDAR };

interface Person {
  key: string;
  full: string;
  short: string;
  email: string;
  team: string;
  title: string;
  roles: string[];
  manager?: string;
  mfa?: boolean;
  status?: "active" | "on_leave" | "locked" | "left";
  accepts?: boolean;
  capacity?: number;
  skills?: string[];
  regions?: string[];
  color?: string;
  phone?: string;
}

const COLORS = ["#1260E8", "#16835C", "#B86B08", "#7A4CC2", "#0E7C86", "#C23C49", "#3D5A80", "#8A5A00", "#2F6F3E", "#5B4BB7"];

export const PEOPLE: Person[] = [
  { key: "trung", full: "Phạm Đức Trung", short: "Đức Trung", email: "trung@taki.demo", team: TEAM.bgd, title: "Giám đốc kinh doanh", roles: ["sales_director"], mfa: true },
  { key: "hung", full: "Lê Đức Hùng", short: "Đức Hùng", email: "hung@taki.demo", team: TEAM.b2b, title: "Trưởng nhóm sales doanh nghiệp", roles: ["team_lead"], manager: "trung", accepts: false, capacity: 10 },
  { key: "minhanh", full: "Nguyễn Minh Anh", short: "Minh Anh", email: "minhanh@taki.demo", team: TEAM.b2b, title: "Sales doanh nghiệp", roles: ["sales"], manager: "hung", accepts: true, capacity: 25, skills: [PRD.coachingAi, PRD.aiAgent, PRD.workshop], regions: ["Hà Nội", "TP.HCM"], phone: "+84901000201" },
  { key: "tuan", full: "Trần Quốc Tuấn", short: "Quốc Tuấn", email: "tuan@taki.demo", team: TEAM.b2b, title: "Sales doanh nghiệp", roles: ["sales"], manager: "hung", accepts: true, capacity: 25, skills: [PRD.coachingAi, PRD.aiAgent, PRD.workshop], regions: ["Hà Nội", "TP.HCM"] },
  { key: "khanh", full: "Vũ Minh Khánh", short: "Minh Khánh", email: "khanh@taki.demo", team: TEAM.b2b, title: "Sales doanh nghiệp (đã nghỉ việc)", roles: ["sales"], manager: "hung", status: "left", accepts: true, capacity: 25, skills: [PRD.coachingAi, PRD.workshop], regions: ["Hà Nội"] },
  { key: "hoa", full: "Đỗ Thanh Hoa", short: "Thanh Hoa", email: "hoa@taki.demo", team: TEAM.b2c, title: "Trưởng nhóm sales khoá học", roles: ["team_lead"], manager: "trung", accepts: false, capacity: 10 },
  { key: "thao", full: "Ngô Phương Thảo", short: "Phương Thảo", email: "thao@taki.demo", team: TEAM.b2c, title: "Sales khoá học", roles: ["sales"], manager: "hoa", accepts: true, capacity: 40, skills: [PRD.aiOwner, PRD.tenX], regions: ["Hà Nội", "TP.HCM", "Đà Nẵng"] },
  { key: "duc", full: "Phan Văn Đức", short: "Văn Đức", email: "duc@taki.demo", team: TEAM.b2c, title: "Sales khoá học", roles: ["sales"], manager: "hoa", accepts: true, capacity: 40, skills: [PRD.aiOwner, PRD.tenX], regions: ["Hà Nội", "TP.HCM"] },
  { key: "lan", full: "Bùi Ngọc Lan", short: "Ngọc Lan", email: "lan@taki.demo", team: TEAM.b2c, title: "Sales khoá học và cộng đồng", roles: ["sales"], manager: "hoa", accepts: true, capacity: 40, skills: [PRD.aiOwner, PRD.tenX, PRD.community], regions: ["Hà Nội"] },
  { key: "nam", full: "Nguyễn Hoàng Nam", short: "Hoàng Nam", email: "nam@taki.demo", team: TEAM.mkt, title: "Trưởng phòng Marketing", roles: ["marketing"], manager: "trung" },
  { key: "my", full: "Lê Trà My", short: "Trà My", email: "my@taki.demo", team: TEAM.cskh, title: "Chăm sóc khách hàng", roles: ["cskh"], manager: "trung" },
  { key: "linh", full: "Hoàng Khánh Linh", short: "Khánh Linh", email: "linh@taki.demo", team: TEAM.tc, title: "Kế toán công nợ", roles: ["finance"] },
  { key: "huy", full: "Nguyễn Quang Huy", short: "Quang Huy", email: "huy@taki.demo", team: TEAM.kt, title: "Quản trị kỹ thuật", roles: ["it_admin"], mfa: true }
];

/** Chủ sở hữu thuộc hai doanh nghiệp: chọn không gian khi đăng nhập; không hợp nhất khách hàng/số liệu giữa hai bên. */
export const OWNER = { key: "quang", full: "Lê Văn Quang", short: "Văn Quang", email: "quang@group.demo" };

const uid = (key: string) => `usr_${key}`;

export const TEAMS: { id: string; code: string; name: string; kind: string; lead: string | null; tenant?: string }[] = [
  { id: TEAM.bgd, code: "BGD", name: "Ban điều hành kinh doanh", kind: "management", lead: "trung" },
  { id: TEAM.b2b, code: "B2B", name: "Sales doanh nghiệp", kind: "sales_b2b", lead: "hung" },
  { id: TEAM.b2c, code: "B2C", name: "Sales khoá học", kind: "sales_b2c", lead: "hoa" },
  { id: TEAM.mkt, code: "MKT", name: "Marketing", kind: "marketing", lead: "nam" },
  { id: TEAM.cskh, code: "CSKH", name: "Chăm sóc khách hàng", kind: "cskh", lead: "my" },
  { id: TEAM.tc, code: "TC", name: "Tài chính", kind: "finance", lead: "linh" },
  { id: TEAM.kt, code: "KT", name: "Kỹ thuật và vận hành", kind: "ops", lead: "huy" }
];

export function worldTables(): Record<string, Row[]> {
  const hash = demoHash();
  const tenants: Row[] = [
    {
      id: T, name: "TAKI Academy (dữ liệu mô phỏng)", short_name: "TAKI Academy", slug: "taki", email_domain: "taki.demo", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true,
      settings: { mfa_required: false, block_anomalous_login: true, import_max_mb: 5, import_max_rows: 5000, export_link_minutes: 10, default_currency: "VND", stage_age_limit_days: 14, silent_customer_days: 7, sso: { enabled: false, provider: "Microsoft 365", note: "Chưa cấu hình nhà cung cấp SSO; bật sau khi xác minh" }, payload_retention_days: 30 },
      created_at: CREATED, version: 1
    },
    { id: BETA, name: "Công ty Beta (kiểm thử cách ly)", short_name: "Beta", slug: "beta", email_domain: "beta.demo", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true, settings: { default_currency: "VND", import_max_mb: 5 }, created_at: CREATED, version: 1 }
  ];
  const users: Row[] = [
    ...PEOPLE.map((p) => ({ id: uid(p.key), name: p.full, email: p.email, status: p.status === "left" ? "disabled" : "active", password_hash: hash, mfa_enabled: Boolean(p.mfa), is_service: false, created_at: CREATED })),
    { id: uid(OWNER.key), name: OWNER.full, email: OWNER.email, status: "active", password_hash: hash, mfa_enabled: false, is_service: false, created_at: CREATED },
    { id: "usr_beta_an", name: "Trần Văn An", email: "an@beta.demo", status: "active", password_hash: hash, mfa_enabled: false, is_service: false, created_at: CREATED },
    { id: "usr_beta_thu", name: "Lý Thu", email: "thu@beta.demo", status: "active", password_hash: hash, mfa_enabled: false, is_service: false, created_at: CREATED }
  ];
  const cal = { days: CALENDAR.days, start: CALENDAR.start, end: CALENDAR.end, breaks: CALENDAR.breaks, holidays: ["2026-12-31", "2027-01-01"] };
  const teams: Row[] = [
    ...TEAMS.map((t) => ({ id: t.id, tenant_id: T, code: t.code, name: t.name, kind: t.kind, lead_member_id: t.lead ? M(t.lead) : null, timezone: "Asia/Ho_Chi_Minh", work_calendar: cal, created_at: CREATED, version: 1 })),
    { id: TEAM.beta, tenant_id: BETA, code: "SALES", name: "Kinh doanh Beta", kind: "sales_b2b", lead_member_id: "mem_beta_an", timezone: "Asia/Ho_Chi_Minh", work_calendar: cal, created_at: CREATED, version: 1 }
  ];
  const members: Row[] = PEOPLE.map((p, i) => ({
    id: M(p.key), tenant_id: T, full_name: p.full, display_name: p.short, email: p.email, phone: p.phone ?? null, title: p.title, team_id: p.team, manager_id: p.manager ? M(p.manager) : null, kind: "employee",
    status: p.status ?? "active", hr_source_ref: `HR-${String(i + 1).padStart(3, "0")}`, hr_synced_at: vn("2026-11-23", "06:00"), timezone: "Asia/Ho_Chi_Minh", avatar_color: p.color ?? COLORS[i % COLORS.length], avatar_url: null,
    accepts_leads: Boolean(p.accepts), lead_capacity: p.capacity ?? 0, skills: p.skills ?? [], regions: p.regions ?? [], capacity_confirmed_by: p.accepts ? M(p.manager ?? "trung") : null, capacity_confirmed_at: p.accepts ? vn("2026-11-01") : null,
    left_at: p.status === "left" ? vn("2026-11-15", "17:30") : null, search_text: fold(`${p.full} ${p.short} ${p.email} ${p.title}`), created_at: CREATED, updated_at: vn("2026-11-15"), version: p.status === "left" ? 2 : 1
  }));
  members.push(
    { id: M(OWNER.key), tenant_id: T, full_name: OWNER.full, display_name: OWNER.short, email: OWNER.email, phone: null, title: "Chủ sở hữu (mô phỏng)", team_id: TEAM.bgd, manager_id: null, kind: "employee", status: "active", hr_source_ref: null, hr_synced_at: null, timezone: "Asia/Ho_Chi_Minh", avatar_color: "#3D5A80", avatar_url: null, accepts_leads: false, lead_capacity: 0, skills: [], regions: [], capacity_confirmed_by: null, capacity_confirmed_at: null, left_at: null, search_text: fold(`${OWNER.full} ${OWNER.email}`), created_at: CREATED, updated_at: CREATED, version: 1 },
    { id: "mem_beta_an", tenant_id: BETA, full_name: "Trần Văn An", display_name: "Văn An", email: "an@beta.demo", phone: null, title: "Giám đốc kinh doanh", team_id: TEAM.beta, manager_id: null, kind: "employee", status: "active", hr_source_ref: null, hr_synced_at: null, timezone: "Asia/Ho_Chi_Minh", avatar_color: "#16835C", avatar_url: null, accepts_leads: false, lead_capacity: 0, skills: [], regions: [], capacity_confirmed_by: null, capacity_confirmed_at: null, left_at: null, search_text: fold("Trần Văn An"), created_at: CREATED, updated_at: CREATED, version: 1 },
    { id: "mem_beta_thu", tenant_id: BETA, full_name: "Lý Thu", display_name: "Lý Thu", email: "thu@beta.demo", phone: null, title: "Sales", team_id: TEAM.beta, manager_id: "mem_beta_an", kind: "employee", status: "active", hr_source_ref: null, hr_synced_at: null, timezone: "Asia/Ho_Chi_Minh", avatar_color: "#7A4CC2", avatar_url: null, accepts_leads: true, lead_capacity: 20, skills: [], regions: [], capacity_confirmed_by: "mem_beta_an", capacity_confirmed_at: CREATED, left_at: null, search_text: fold("Lý Thu"), created_at: CREATED, updated_at: CREATED, version: 1 },
    { id: "mem_beta_quang", tenant_id: BETA, full_name: OWNER.full, display_name: OWNER.short, email: OWNER.email, phone: null, title: "Chủ sở hữu (mô phỏng)", team_id: TEAM.beta, manager_id: null, kind: "employee", status: "active", hr_source_ref: null, hr_synced_at: null, timezone: "Asia/Ho_Chi_Minh", avatar_color: "#3D5A80", avatar_url: null, accepts_leads: false, lead_capacity: 0, skills: [], regions: [], capacity_confirmed_by: null, capacity_confirmed_at: null, left_at: null, search_text: fold(OWNER.full), created_at: CREATED, updated_at: CREATED, version: 1 }
  );
  const team_memberships: Row[] = [
    ...PEOPLE.map((p) => ({ tenant_id: T, team_id: p.team, member_id: M(p.key), role: TEAMS.find((t) => t.id === p.team)?.lead === p.key ? "lead" : "member" })),
    { tenant_id: T, team_id: TEAM.bgd, member_id: M(OWNER.key), role: "member" },
    { tenant_id: BETA, team_id: TEAM.beta, member_id: "mem_beta_an", role: "lead" },
    { tenant_id: BETA, team_id: TEAM.beta, member_id: "mem_beta_thu", role: "member" },
    { tenant_id: BETA, team_id: TEAM.beta, member_id: "mem_beta_quang", role: "member" }
  ];
  const memberships: Row[] = [
    ...PEOPLE.map((p) => ({ id: `ms_${p.key}`, tenant_id: T, user_id: uid(p.key), member_id: M(p.key), roles: p.roles, kind: "employee", status: p.status === "left" ? "revoked" : "active", valid_from: "2025-01-06", valid_to: p.status === "left" ? "2026-11-16" : null, created_at: CREATED, updated_at: p.status === "left" ? vn("2026-11-15") : CREATED, version: p.status === "left" ? 2 : 1 })),
    { id: "ms_quang_taki", tenant_id: T, user_id: uid(OWNER.key), member_id: M(OWNER.key), roles: ["sales_director"], kind: "employee", status: "active", valid_from: "2025-01-06", valid_to: null, created_at: CREATED, updated_at: CREATED, version: 1 },
    { id: "ms_beta_an", tenant_id: BETA, user_id: "usr_beta_an", member_id: "mem_beta_an", roles: ["sales_director"], kind: "employee", status: "active", valid_from: "2025-01-06", valid_to: null, created_at: CREATED, updated_at: CREATED, version: 1 },
    { id: "ms_beta_thu", tenant_id: BETA, user_id: "usr_beta_thu", member_id: "mem_beta_thu", roles: ["sales"], kind: "employee", status: "active", valid_from: "2025-01-06", valid_to: null, created_at: CREATED, updated_at: CREATED, version: 1 },
    { id: "ms_beta_quang", tenant_id: BETA, user_id: uid(OWNER.key), member_id: "mem_beta_quang", roles: ["sales_director"], kind: "employee", status: "active", valid_from: "2025-01-06", valid_to: null, created_at: CREATED, updated_at: CREATED, version: 1 }
  ];
  // Ngọc Lan nghỉ phép (đồng bộ từ nhân sự) 23/11 - 27/11: không nhận lead mới (AC06)
  const member_leaves: Row[] = [{ id: "lv_lan_2311", tenant_id: T, member_id: M("lan"), starts_on: "2026-11-23", ends_on: "2026-11-27", source: "hr_sync", synced_at: vn("2026-11-20", "06:00") }];
  return { tenants, users, teams, members, team_memberships, memberships, member_leaves };
}

// ---------------- Sản phẩm, giá, chính sách giảm giá ----------------

export const PRODUCTS = [
  { id: PRD.aiOwner, sku: "AI-CDN", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", kind: "course", segment: "b2c", price: "12000000", tax: "10", unit: "học viên", benefits: ["8 buổi học trực tuyến", "Bộ mẫu prompt theo ngành", "Nhóm hỏi đáp 3 tháng"], months: 3 },
  { id: PRD.tenX, sku: "10X-SALES", name: "Khoá 10X Sales", kind: "course", segment: "b2c", price: "9000000", tax: "10", unit: "học viên", benefits: ["Quy trình bán hàng 4 bước", "Bài tập thực hành có chấm"], months: 2 },
  { id: PRD.coachingAi, sku: "COACH-AI", name: "Coaching AI doanh nghiệp", kind: "coaching", segment: "b2b", price: "80000000", tax: "10", unit: "gói", benefits: ["Khảo sát quy trình", "12 buổi coaching đội ngũ", "Bộ quy trình ứng dụng AI"], months: 3 },
  { id: PRD.aiAgent, sku: "AI-AGENT", name: "Triển khai AI Agent cho doanh nghiệp", kind: "service", segment: "b2b", price: "150000000", tax: null, unit: "dự án", benefits: ["Phân tích nghiệp vụ", "Dựng Agent theo quy trình", "Bàn giao vận hành"], months: 4 },
  { id: PRD.community, sku: "CD-12T", name: "Gia hạn cộng đồng doanh nhân 12 tháng", kind: "membership", segment: "both", price: "6000000", tax: "10", unit: "thành viên", benefits: ["Sinh hoạt định kỳ", "Kho tài liệu thành viên"], months: 12 },
  { id: PRD.workshop, sku: "WS-AI-1N", name: "Workshop AI nội bộ 1 ngày", kind: "service", segment: "b2b", price: "25000000", tax: "10", unit: "buổi", benefits: ["1 ngày tại doanh nghiệp", "Tài liệu thực hành"], months: null }
] as const;

export function productTables(): Record<string, Row[]> {
  const at = vn("2026-01-02");
  const products: Row[] = PRODUCTS.map((p) => ({ id: p.id, tenant_id: T, sku: p.sku, name: p.name, kind: p.kind, segment: p.segment, description: `${p.name} (dữ liệu mô phỏng)`, benefits: [...p.benefits], unit: p.unit, duration_months: p.months, sale_conditions: p.segment === "b2b" ? "Bán cho doanh nghiệp; cần khảo sát trước báo giá" : "Bán cho cá nhân; xác nhận lịch học trước ghi danh", active: true, catalog_source: "catalog_demo", catalog_ref: `CAT-${p.sku}`, catalog_synced_at: vn("2026-11-23", "06:00"), created_at: at, version: 1 }));
  products.push({ id: "prd_beta_consult", tenant_id: BETA, sku: "BT-CONSULT", name: "Tư vấn Beta", kind: "service", segment: "b2b", description: "Sản phẩm của Beta", benefits: [], unit: "gói", duration_months: null, sale_conditions: null, active: true, catalog_source: "catalog_demo", catalog_ref: null, catalog_synced_at: null, created_at: at, version: 1 });
  const product_prices: Row[] = [];
  for (const p of PRODUCTS) {
    const taxState = p.tax ? "configured" : "not_configured";
    const taxNote = p.tax ? "Thuế suất cấu hình minh hoạ; kế toán cần xác nhận trước dùng thật" : "Chưa cấu hình thuế: chặn phát hành báo giá bản thanh toán cuối";
    if (p.id === PRD.coachingAi) {
      product_prices.push({ id: "pp_coaching_v1", tenant_id: T, product_id: p.id, price_version: 1, price: "75000000", currency: "VND", tax_state: "configured", tax_rate: "10", tax_note: taxNote, effective_from: "2026-01-01", effective_to: "2026-10-01", status: "retired", approved_by: M("trung"), created_at: at });
      product_prices.push({ id: "pp_coaching_v2", tenant_id: T, product_id: p.id, price_version: 2, price: p.price, currency: "VND", tax_state: "configured", tax_rate: "10", tax_note: taxNote, effective_from: "2026-10-01", effective_to: null, status: "active", approved_by: M("trung"), created_at: vn("2026-09-20") });
    } else {
      product_prices.push({ id: `pp_${p.id.slice(4)}_v1`, tenant_id: T, product_id: p.id, price_version: 1, price: p.price, currency: "VND", tax_state: taxState, tax_rate: p.tax, tax_note: taxNote, effective_from: "2026-01-01", effective_to: null, status: "active", approved_by: M("trung"), created_at: at });
    }
  }
  product_prices.push({ id: "pp_beta_v1", tenant_id: BETA, product_id: "prd_beta_consult", price_version: 1, price: "30000000", currency: "VND", tax_state: "configured", tax_rate: "10", tax_note: null, effective_from: "2026-01-01", effective_to: null, status: "active", approved_by: "mem_beta_an", created_at: at });
  const discount_policies: Row[] = [
    { id: "dp_taki_v1", tenant_id: T, version: 1, tiers: [{ max_pct: "5", approver: "none" }, { max_pct: "15", approver: "team_lead" }, { max_pct: "100", approver: "sales_director" }], status: "active", is_illustrative: true, effective_from: "2026-01-01", approved_by: M("trung"), created_at: at },
    { id: "dp_beta_v1", tenant_id: BETA, version: 1, tiers: [{ max_pct: "10", approver: "none" }, { max_pct: "100", approver: "sales_director" }], status: "active", is_illustrative: true, effective_from: "2026-01-01", approved_by: "mem_beta_an", created_at: at }
  ];
  return { products, product_prices, discount_policies };
}

// ---------------- Pipeline ----------------

export const STAGES: { id: string; pipeline: string; key: string; name: string; pos: number; prob: string; criteria: string[]; won?: boolean; lost?: boolean }[] = [
  { id: STG.b2cVerify, pipeline: PL.b2c, key: "verify", name: "Xác minh nhu cầu", pos: 1, prob: "10", criteria: ["next_action"] },
  { id: STG.b2cConsult, pipeline: PL.b2c, key: "consult", name: "Tư vấn", pos: 2, prob: "30", criteria: ["next_action", "need", "product_interest"] },
  { id: STG.b2cProposal, pipeline: PL.b2c, key: "proposal", name: "Đề xuất", pos: 3, prob: "50", criteria: ["next_action", "amount", "expected_close_date"] },
  { id: STG.b2cDecision, pipeline: PL.b2c, key: "decision", name: "Chờ quyết định", pos: 4, prob: "70", criteria: ["next_action", "valid_quote"] },
  { id: STG.b2cWon, pipeline: PL.b2c, key: "won", name: "Thắng", pos: 5, prob: "100", criteria: ["acceptance_evidence"], won: true },
  { id: STG.b2cLost, pipeline: PL.b2c, key: "lost", name: "Mất", pos: 6, prob: "0", criteria: [], lost: true },
  { id: STG.b2bDiscovery, pipeline: PL.b2b, key: "discovery", name: "Discovery", pos: 1, prob: "10", criteria: ["next_action"] },
  { id: STG.b2bQualified, pipeline: PL.b2b, key: "qualified", name: "Đủ điều kiện", pos: 2, prob: "25", criteria: ["next_action", "need", "product_interest"] },
  { id: STG.b2bSolution, pipeline: PL.b2b, key: "solution", name: "Giải pháp", pos: 3, prob: "40", criteria: ["next_action", "amount", "expected_close_date"] },
  { id: STG.b2bQuote, pipeline: PL.b2b, key: "quote", name: "Báo giá", pos: 4, prob: "60", criteria: ["next_action", "valid_quote"] },
  { id: STG.b2bNegotiation, pipeline: PL.b2b, key: "negotiation", name: "Đàm phán", pos: 5, prob: "80", criteria: ["next_action", "decision_maker"] },
  { id: STG.b2bWon, pipeline: PL.b2b, key: "won", name: "Thắng", pos: 6, prob: "100", criteria: ["acceptance_evidence"], won: true },
  { id: STG.b2bLost, pipeline: PL.b2b, key: "lost", name: "Mất", pos: 7, prob: "0", criteria: [], lost: true }
];

export const LOSS_REASONS = [
  { code: "price", label: "Giá chưa phù hợp", comp: false },
  { code: "timing", label: "Thời điểm chưa phù hợp", comp: false },
  { code: "not_fit", label: "Sản phẩm chưa phù hợp nhu cầu", comp: false },
  { code: "competitor", label: "Chọn đơn vị khác", comp: true },
  { code: "no_budget", label: "Chưa có ngân sách", comp: false },
  { code: "no_response", label: "Khách không phản hồi", comp: false }
];

export function pipelineTables(): Record<string, Row[]> {
  const at = vn("2026-01-02");
  const pipelines: Row[] = [
    { id: PL.b2c, tenant_id: T, code: "B2C", name: "Bán khoá học (B2C)", kind: "b2c", require_next_action: true, config_version: 1, active: true, created_at: at, updated_at: at, version: 1 },
    { id: PL.b2b, tenant_id: T, code: "B2B", name: "Coaching và triển khai AI (B2B)", kind: "b2b", require_next_action: true, config_version: 1, active: true, created_at: at, updated_at: at, version: 1 },
    { id: "pl_beta", tenant_id: BETA, code: "B2B", name: "Pipeline Beta", kind: "b2b", require_next_action: true, config_version: 1, active: true, created_at: at, updated_at: at, version: 1 }
  ];
  const pipeline_stages: Row[] = STAGES.map((s) => ({ id: s.id, tenant_id: T, pipeline_id: s.pipeline, key: s.key, name: s.name, position: s.pos, probability: s.prob, entry_criteria: s.criteria, exit_note: null, is_won: Boolean(s.won), is_lost: Boolean(s.lost), active: true, retired_at: null, version: 1 }));
  pipeline_stages.push(
    { id: "stg_beta_open", tenant_id: BETA, pipeline_id: "pl_beta", key: "open", name: "Đang làm", position: 1, probability: "30", entry_criteria: ["next_action"], exit_note: null, is_won: false, is_lost: false, active: true, retired_at: null, version: 1 },
    { id: "stg_beta_won", tenant_id: BETA, pipeline_id: "pl_beta", key: "won", name: "Thắng", position: 2, probability: "100", entry_criteria: [], exit_note: null, is_won: true, is_lost: false, active: true, retired_at: null, version: 1 },
    { id: "stg_beta_lost", tenant_id: BETA, pipeline_id: "pl_beta", key: "lost", name: "Mất", position: 3, probability: "0", entry_criteria: [], exit_note: null, is_won: false, is_lost: true, active: true, retired_at: null, version: 1 }
  );
  const pipeline_config_versions: Row[] = [PL.b2c, PL.b2b].map((pid) => ({ id: `pcv_${pid}_1`, tenant_id: T, pipeline_id: pid, config_version: 1, snapshot: { stages: STAGES.filter((s) => s.pipeline === pid).map((s) => ({ key: s.key, name: s.name, probability: s.prob, entry_criteria: s.criteria })) }, note: "Cấu hình khởi đầu (minh hoạ, cần giám đốc kinh doanh duyệt)", migration_plan: null, created_by: M("trung"), created_at: at }));
  const loss_reasons: Row[] = LOSS_REASONS.map((r, i) => ({ id: `lr_${r.code}`, tenant_id: T, code: r.code, label: r.label, requires_competitor: r.comp, active: true, position: i + 1 }));
  return { pipelines, pipeline_stages, pipeline_config_versions, loss_reasons };
}

// ---------------- Khách hàng, liên hệ, doanh nghiệp ----------------

interface CustSpec { id: string; code: string; kind: "person" | "organization"; name: string; owner: string; team: string; lifecycle: string; region: string; account?: { id: string; legal: string; short: string; industry: string; size: string; tax?: string; website?: string; address: string }; contacts: { id: string; name: string; email?: string; phone?: string; title?: string; role?: string; primary?: boolean; shared?: boolean }[]; created: string; tags?: string[]; lead?: string }

export const CUSTOMERS: CustSpec[] = [
  { id: CUS.minhAn, code: "KH-001", kind: "organization", name: "Công ty Minh An", owner: "minhanh", team: TEAM.b2b, lifecycle: "prospect", region: "Hà Nội", created: "2026-11-16", lead: LEAD.l101, tags: ["Phân phối"],
    account: { id: ACC.minhAn, legal: "Công ty TNHH Thương mại Minh An (mô phỏng)", short: "Minh An", industry: "Phân phối thiết bị văn phòng", size: "50-200", tax: "0109999001", website: "minhan.example", address: "Cầu Giấy, Hà Nội" },
    contacts: [
      { id: CON.an, name: "Phạm Văn An", email: "an.pham@minhan.example", phone: "0912 000 101", title: "Giám đốc", role: "decision_maker", primary: true },
      { id: CON.trang, name: "Lê Thu Trang", email: "trang.le@minhan.example", phone: "0912 000 102", title: "Trưởng phòng Nhân sự", role: "champion" },
      { id: CON.ke, name: "Đỗ Minh Kế", email: "ketoan@minhan.example", title: "Kế toán trưởng", role: "accountant" }
    ] },
  { id: CUS.anPhat, code: "KH-002", kind: "organization", name: "Công ty An Phát", owner: "minhanh", team: TEAM.b2b, lifecycle: "prospect", region: "Hà Nội", created: "2026-10-28", tags: ["Xây dựng"],
    account: { id: ACC.anPhat, legal: "Công ty CP Xây dựng An Phát (mô phỏng)", short: "An Phát", industry: "Xây dựng", size: "200+", address: "Thanh Xuân, Hà Nội" },
    contacts: [{ id: CON.phat, name: "Trần Đình Phát", email: "phat.tran@anphat.example", phone: "0913 000 201", title: "Phó Tổng giám đốc", role: "decision_maker", primary: true }] },
  { id: CUS.binhMinh, code: "KH-003", kind: "organization", name: "Công ty Bình Minh", owner: "minhanh", team: TEAM.b2b, lifecycle: "prospect", region: "Hà Nội", created: "2026-11-20", lead: LEAD.l102, tags: ["Bán lẻ"],
    account: { id: ACC.binhMinh, legal: "Công ty TNHH Bình Minh (mô phỏng)", short: "Bình Minh", industry: "Bán lẻ", size: "50-200", address: "Long Biên, Hà Nội" },
    contacts: [{ id: CON.binh, name: "Ngô Văn Bình", email: "binh.ngo@binhminh.example", phone: "0914 000 301", title: "Giám đốc kinh doanh", role: "influencer", primary: true }] },
  { id: CUS.haiDang, code: "KH-004", kind: "organization", name: "Công ty Hải Đăng", owner: "minhanh", team: TEAM.b2b, lifecycle: "customer", region: "TP.HCM", created: "2026-09-15", lead: LEAD.l120, tags: ["Logistics"],
    account: { id: ACC.haiDang, legal: "Công ty TNHH Hải Đăng (mô phỏng)", short: "Hải Đăng", industry: "Vận tải", size: "50-200", address: "Quận 7, TP.HCM" },
    contacts: [{ id: CON.haiDang, name: "Phan Thị Liên", email: "lien.phan@haidang.example", phone: "0915 000 401", title: "Giám đốc nhân sự", role: "decision_maker", primary: true }] },
  { id: CUS.thanhCong, code: "KH-005", kind: "organization", name: "Công ty Thành Công Logistics", owner: "tuan", team: TEAM.b2b, lifecycle: "customer", region: "Hà Nội", created: "2026-10-20", tags: ["Logistics"],
    account: { id: ACC.thanhCong, legal: "Công ty CP Thành Công Logistics (mô phỏng)", short: "Thành Công", industry: "Logistics", size: "200+", address: "Hoàng Mai, Hà Nội" },
    contacts: [{ id: CON.thanhCong, name: "Vũ Mạnh Hùng", email: "hung.vu@thanhcong.example", phone: "0916 000 501", title: "Trưởng phòng Đào tạo", role: "decision_maker", primary: true }] },
  { id: CUS.saoViet, code: "KH-006", kind: "organization", name: "Công ty Sao Việt", owner: "tuan", team: TEAM.b2b, lifecycle: "prospect", region: "TP.HCM", created: "2026-10-05",
    account: { id: ACC.saoViet, legal: "Công ty TNHH Sao Việt (mô phỏng)", short: "Sao Việt", industry: "Thương mại điện tử", size: "10-50", address: "Quận 3, TP.HCM" },
    contacts: [{ id: CON.saoViet, name: "Hồ Văn Tú", email: "tu.ho@saoviet.example", phone: "0917 000 601", title: "Giám đốc", role: "decision_maker", primary: true }] },
  { id: CUS.dongA, code: "KH-007", kind: "organization", name: "Công ty Đông Á Food", owner: "khanh", team: TEAM.b2b, lifecycle: "prospect", region: "Hà Nội", created: "2026-11-02",
    account: { id: ACC.dongA, legal: "Công ty TNHH Thực phẩm Đông Á (mô phỏng)", short: "Đông Á Food", industry: "Thực phẩm", size: "50-200", address: "Đông Anh, Hà Nội" },
    contacts: [{ id: CON.dongA, name: "Đào Thị Nga", email: "nga.dao@donga.example", phone: "0918 000 701", title: "Trưởng phòng Nhân sự", role: "influencer", primary: true }] },
  { id: CUS.vietLong, code: "KH-008", kind: "organization", name: "Công ty Việt Long", owner: "tuan", team: TEAM.b2b, lifecycle: "prospect", region: "TP.HCM", created: "2026-10-12",
    account: { id: ACC.vietLong, legal: "Công ty CP Việt Long (mô phỏng)", short: "Việt Long", industry: "Sản xuất", size: "200+", address: "Bình Dương" },
    contacts: [{ id: CON.vietLong, name: "Mạc Văn Long", email: "long.mac@vietlong.example", phone: "0919 000 801", title: "Tổng giám đốc", role: "decision_maker", primary: true }] },
  { id: CUS.hoangYen, code: "KH-009", kind: "person", name: "Trần Hoàng Yến", owner: "thao", team: TEAM.b2c, lifecycle: "customer", region: "Hà Nội", created: "2026-10-28", lead: LEAD.l119, contacts: [{ id: CON.hoangYen, name: "Trần Hoàng Yến", email: "hoangyen@mail.example", phone: "0981 000 901", primary: true }] },
  { id: CUS.quocBao, code: "KH-010", kind: "person", name: "Lê Quốc Bảo", owner: "duc", team: TEAM.b2c, lifecycle: "customer", region: "TP.HCM", created: "2026-11-12", lead: LEAD.l118, contacts: [{ id: CON.quocBao, name: "Lê Quốc Bảo", email: "quocbao@mail.example", phone: "0982 000 902", primary: true }] },
  { id: CUS.maiHuong, code: "KH-011", kind: "person", name: "Nguyễn Mai Hương", owner: "thao", team: TEAM.b2c, lifecycle: "prospect", region: "Hà Nội", created: "2026-11-19", lead: LEAD.l117, contacts: [{ id: CON.maiHuong, name: "Nguyễn Mai Hương", email: "maihuong@mail.example", phone: "0983 000 903", primary: true }] },
  { id: CUS.tuanKiet, code: "KH-012", kind: "person", name: "Phạm Tuấn Kiệt", owner: "duc", team: TEAM.b2c, lifecycle: "prospect", region: "TP.HCM", created: "2026-11-14", contacts: [{ id: CON.tuanKiet, name: "Phạm Tuấn Kiệt", email: "tuankiet@mail.example", phone: "0984 000 904", primary: true }] },
  { id: CUS.ngocAnh, code: "KH-013", kind: "person", name: "Đặng Ngọc Ánh", owner: "thao", team: TEAM.b2c, lifecycle: "prospect", region: "Đà Nẵng", created: "2026-10-30", contacts: [{ id: CON.ngocAnh, name: "Đặng Ngọc Ánh", email: "ngocanh@mail.example", phone: "0985 000 905", primary: true }] },
  { id: CUS.minhChau, code: "KH-014", kind: "person", name: "Võ Minh Châu", owner: "thao", team: TEAM.b2c, lifecycle: "customer", region: "Hà Nội", created: "2025-11-20", tags: ["Thành viên cộng đồng"], contacts: [{ id: CON.minhChau, name: "Võ Minh Châu", email: "minhchau@mail.example", phone: "0986 000 906", primary: true }] }
];

export function customerTables(): Record<string, Row[]> {
  const customers: Row[] = [];
  const contacts: Row[] = [];
  const accounts: Row[] = [];
  const account_contacts: Row[] = [];
  for (const c of CUSTOMERS) {
    const at = vn(c.created, "10:00");
    const primary = c.contacts.find((x) => x.primary) ?? c.contacts[0];
    customers.push({ id: c.id, tenant_id: T, code: c.code, kind: c.kind, display_name: c.name, contact_id: c.kind === "person" ? primary.id : null, account_id: c.account?.id ?? null, owner_id: M(c.owner), team_id: c.team, lifecycle: c.lifecycle, segment: c.kind === "organization" ? "B2B" : "B2C", region: c.region, tags: c.tags ?? [], source_lead_id: c.lead ?? null, merged_into_id: null, is_test: false, search_text: fold(`${c.code} ${c.name} ${c.account?.legal ?? ""} ${c.contacts.map((x) => `${x.name} ${x.email ?? ""} ${normalizePhone(x.phone).e164 ?? ""}`).join(" ")}`), created_by: M(c.owner), created_at: at, updated_at: at, version: 1 });
    if (c.account) {
      accounts.push({ id: c.account.id, tenant_id: T, customer_id: c.id, legal_name: c.account.legal, short_name: c.account.short, tax_code: c.account.tax ?? null, industry: c.account.industry, size_band: c.account.size, website: c.account.website ?? null, address: c.account.address, parent_account_id: null, search_text: fold(`${c.account.legal} ${c.account.short} ${c.account.tax ?? ""}`), created_by: M(c.owner), created_at: at, updated_at: at, version: 1 });
    }
    for (const p of c.contacts) {
      const ph = normalizePhone(p.phone);
      const em = normalizeEmail(p.email);
      contacts.push({ id: p.id, tenant_id: T, customer_id: c.kind === "person" ? c.id : null, display_name: p.name, email: p.email ?? null, email_norm: em.normalized, phone: ph.e164 ? p.phone : null, phone_norm: ph.e164, phone_raw: p.phone ?? null, phone_shared: Boolean(p.shared), verified_at: at, title: p.title ?? null, city: c.region, search_text: fold(`${p.name} ${p.email ?? ""} ${ph.e164 ?? ""} ${p.title ?? ""}`), merged_into_id: null, created_by: M(c.owner), created_at: at, updated_at: at, version: 1 });
      if (c.account) account_contacts.push({ id: `ac_${p.id}`, tenant_id: T, account_id: c.account.id, contact_id: p.id, role: p.role ?? "other", is_primary: Boolean(p.primary), valid_from: c.created, valid_to: null, note: null, created_by: M(c.owner), created_at: at, version: 1 });
    }
  }
  // Chi nhánh TP.HCM của Minh An: Lê Thu Trang đồng thời là đầu mối đào tạo ở chi nhánh (một người, hai quan hệ, không nhân bản danh tính)
  const mAt = vn("2026-11-18", "10:00");
  accounts.push({ id: ACC.minhAnHcm, tenant_id: T, customer_id: CUS.minhAn, legal_name: "Chi nhánh Minh An TP.HCM (mô phỏng)", short_name: "Minh An HCM", tax_code: null, industry: "Phân phối thiết bị văn phòng", size_band: "10-50", website: null, address: "Quận 10, TP.HCM", parent_account_id: ACC.minhAn, search_text: fold("Chi nhánh Minh An TP.HCM"), created_by: M("minhanh"), created_at: mAt, updated_at: mAt, version: 1 });
  account_contacts.push({ id: "ac_trang_hcm", tenant_id: T, account_id: ACC.minhAnHcm, contact_id: CON.trang, role: "user", is_primary: false, valid_from: "2026-11-18", valid_to: "2027-06-30", note: "Đầu mối đào tạo chi nhánh trong thời gian triển khai", created_by: M("minhanh"), created_at: mAt, version: 1 });
  // Beta: khách riêng để kiểm thử cách ly (trùng số điện thoại với khách TAKI nhưng KHÔNG được gợi ý trùng chéo doanh nghiệp)
  const bAt = vn("2026-11-01");
  customers.push({ id: CUS.beta1, tenant_id: BETA, code: "KH-001", kind: "person", display_name: "Khách Beta Một", contact_id: CON.beta1, account_id: null, owner_id: "mem_beta_thu", team_id: TEAM.beta, lifecycle: "prospect", segment: "B2C", region: "Hà Nội", tags: [], source_lead_id: LEAD.beta1, merged_into_id: null, is_test: false, search_text: fold("KH-001 Khách Beta Một"), created_by: "mem_beta_thu", created_at: bAt, updated_at: bAt, version: 1 });
  contacts.push({ id: CON.beta1, tenant_id: BETA, customer_id: CUS.beta1, display_name: "Khách Beta Một", email: "beta1@mail.example", email_norm: "beta1@mail.example", phone: "0912 000 101", phone_norm: "+84912000101", phone_raw: "0912 000 101", phone_shared: false, verified_at: bAt, title: null, city: "Hà Nội", search_text: fold("Khách Beta Một beta1@mail.example +84912000101"), merged_into_id: null, created_by: "mem_beta_thu", created_at: bAt, updated_at: bAt, version: 1 });
  return { customers, contacts, accounts, account_contacts };
}

// ---------------- Lead ----------------

interface LeadSpec { id: string; n: number; kind: "b2c" | "b2b"; name: string; org?: string; title?: string; email?: string; phone?: string; region?: string; source: string; system: string; ext?: string; received: string; need?: string; product?: string; team?: string; owner?: string; status: string; assigned?: string; accepted?: string; attempt?: string; connected?: string; qual?: Record<string, unknown>; eng?: Record<string, unknown>; utm?: Record<string, string>; campaign?: string; convert?: { customer: string; contact: string; account?: string; opp?: string; at: string; by: string }; queue?: string; duty?: string; rule?: string; next?: [string, string]; test?: boolean; reason?: string }

const UTM_GOOGLE = { utm_source: "google", utm_medium: "cpc", utm_campaign: "coaching-ai-q4" };
const UTM_FB = { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "khoa-ai-t11" };

export const LEADS: LeadSpec[] = [
  { id: LEAD.l120, n: 100, kind: "b2b", name: "Phan Thị Liên", org: "Công ty Hải Đăng", title: "Giám đốc nhân sự", email: "lien.phan@haidang.example", phone: "0915 000 401", region: "TP.HCM", source: "form", system: "website_form", ext: "wf-20260912-01", received: vn("2026-09-12", "10:05"), need: "Đào tạo đội quản lý ứng dụng AI", product: PRD.coachingAi, team: TEAM.b2b, owner: "minhanh", status: "converted", assigned: vn("2026-09-12", "10:06"), accepted: vn("2026-09-12", "10:12"), attempt: vn("2026-09-12", "10:20"), connected: vn("2026-09-12", "10:20"), qual: { problem: "Đội quản lý chưa dùng AI", decision_role: "decision_maker", company_size: "50-200", scope: "20 quản lý", timing: "Q4", budget: "unknown" }, utm: UTM_GOOGLE, campaign: CMP.aiB2b, convert: { customer: CUS.haiDang, contact: CON.haiDang, account: ACC.haiDang, opp: OPP.o101, at: vn("2026-09-15", "11:00"), by: "minhanh" }, rule: RR.b2b },
  { id: LEAD.l101, n: 101, kind: "b2b", name: "Phạm Văn An", org: "Công ty Minh An", title: "Giám đốc", email: "an.pham@minhan.example", phone: "0912 000 101", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261116-07", received: vn("2026-11-16", "09:12"), need: "Chuẩn hoá quy trình sales và đào tạo đội ngũ dùng AI", product: PRD.coachingAi, team: TEAM.b2b, owner: "minhanh", status: "converted", assigned: vn("2026-11-16", "09:13"), accepted: vn("2026-11-16", "09:20"), attempt: vn("2026-11-16", "09:31"), connected: vn("2026-11-16", "09:31"), qual: { problem: "Quy trình sales chưa chuẩn", decision_role: "decision_maker", company_size: "50-200", scope: "Phòng kinh doanh 25 người", timing: "Tháng 12/2026", budget: "unknown" }, eng: { replied: true, pricing_page_views: 3 }, utm: UTM_GOOGLE, campaign: CMP.aiB2b, convert: { customer: CUS.minhAn, contact: CON.an, account: ACC.minhAn, opp: OPP.o102, at: vn("2026-11-17", "10:00"), by: "minhanh" }, rule: RR.b2b },
  { id: LEAD.l102, n: 102, kind: "b2b", name: "Ngô Văn Bình", org: "Công ty Bình Minh", title: "Giám đốc kinh doanh", email: "binh.ngo@binhminh.example", phone: "0914 000 301", region: "Hà Nội", source: "event", system: "event_checkin", ext: "ev-2111-014", received: vn("2026-11-21", "15:40"), need: "Tìm hiểu coaching AI cho đội bán lẻ", product: PRD.coachingAi, team: TEAM.b2b, owner: "minhanh", status: "converted", assigned: vn("2026-11-21", "15:41"), accepted: vn("2026-11-21", "15:50"), attempt: vn("2026-11-21", "16:05"), connected: vn("2026-11-21", "16:05"), qual: { problem: "Đội bán lẻ cần tăng chuyển đổi", decision_role: "influencer", company_size: "50-200", scope: "unknown", timing: "unknown", budget: "unknown" }, eng: { event_attended: true, replied: true }, campaign: CMP.event, convert: { customer: CUS.binhMinh, contact: CON.binh, account: ACC.binhMinh, opp: OPP.o105, at: vn("2026-11-21", "16:30"), by: "minhanh" }, rule: RR.b2b },
  { id: LEAD.l103, n: 103, kind: "b2b", name: "Trần Thu Hà", org: "Công ty Phú Gia", title: "Trưởng phòng Nhân sự", email: "thuha.tran@phugia.example", phone: "0921 000 103", region: "Hà Nội", source: "event", system: "event_checkin", ext: "ev-2111-031", received: vn("2026-11-23", "09:19"), need: "Đào tạo AI cho khối văn phòng", product: PRD.workshop, team: TEAM.b2b, owner: "minhanh", status: "assigned", assigned: vn("2026-11-23", "09:20"), qual: { decision_role: "influencer", company_size: "unknown" }, eng: { event_attended: true }, campaign: CMP.event, rule: RR.b2b },
  { id: LEAD.l104, n: 104, kind: "b2b", name: "Đinh Công Sơn", org: "Công ty Sơn Hà", title: "Giám đốc vận hành", email: "son.dinh@sonha.example", phone: "0922 000 104", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261119-02", received: vn("2026-11-19", "14:02"), need: "Tự động hoá báo cáo bằng AI Agent", product: PRD.aiAgent, team: TEAM.b2b, owner: "tuan", status: "verifying", assigned: vn("2026-11-19", "14:03"), accepted: vn("2026-11-19", "14:10"), attempt: vn("2026-11-19", "14:25"), connected: vn("2026-11-20", "09:05"), qual: { problem: "Báo cáo thủ công mất 2 ngày/tuần", decision_role: "decision_maker", company_size: "200+", scope: "unknown", timing: "Q1/2027", budget: "unknown" }, eng: { replied: true }, utm: UTM_GOOGLE, campaign: CMP.aiB2b, rule: RR.b2b, next: ["Gọi xác minh phạm vi triển khai", vn("2026-11-24", "10:00")] },
  { id: LEAD.l105, n: 105, kind: "b2c", name: "Lý Thanh Tâm", email: "thanhtam@mail.example", phone: "0931 000 105", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261122-11", received: vn("2026-11-22", "10:15"), need: "Muốn dùng AI viết nội dung bán hàng", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "verifying", assigned: vn("2026-11-22", "10:16"), accepted: vn("2026-11-22", "10:20"), attempt: vn("2026-11-22", "10:40"), qual: { goal: "Viết nội dung bán hàng nhanh hơn" }, eng: { pricing_page_views: 2 }, utm: UTM_FB, campaign: CMP.fbCourse, rule: RR.b2c, next: ["Gọi lại lần 2 (lần 1 không nghe máy)", vn("2026-11-23", "10:30")] },
  { id: LEAD.l106, n: 106, kind: "b2c", name: "Mai Anh Thư", email: "anhthu@mail.example", phone: "0932 000 106", region: "TP.HCM", source: "referral", system: "manual", received: vn("2026-11-20", "16:00"), need: "Học 10X Sales để mở rộng đội bán hàng online", product: PRD.tenX, team: TEAM.b2c, owner: "duc", status: "qualified", assigned: vn("2026-11-20", "16:01"), accepted: vn("2026-11-20", "16:05"), attempt: vn("2026-11-20", "16:15"), connected: vn("2026-11-20", "16:15"), qual: { goal: "Xây đội bán hàng online 5 người", fit: "Phù hợp", schedule: "Tối thứ 3, thứ 5" }, eng: { replied: true }, rule: RR.b2c, next: ["Gửi đề xuất lịch học và học phí", vn("2026-11-23", "15:00")] },
  { id: LEAD.l107, n: 107, kind: "b2c", name: "Nguyễn Văn Hải", email: "vanhai@mail.example", phone: "0912 345 107", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261122-15", received: vn("2026-11-22", "20:10"), need: "Khoá AI cho chủ shop", product: PRD.aiOwner, team: TEAM.b2c, owner: "duc", status: "assigned", assigned: vn("2026-11-23", "08:30"), accepted: vn("2026-11-23", "08:40"), utm: UTM_FB, campaign: CMP.fbCourse, rule: RR.b2c, next: ["Gọi xác minh nhu cầu", vn("2026-11-23", "11:00")] },
  { id: LEAD.l108, n: 108, kind: "b2c", name: "Nguyễn Thị Hạnh", email: "thihanh@mail.example", phone: "0912 345 107", region: "Hà Nội", source: "event", system: "event_checkin", ext: "ev-2111-052", received: vn("2026-11-21", "16:20"), need: "Học AI để quản lý cửa hàng", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "verifying", assigned: vn("2026-11-21", "16:21"), accepted: vn("2026-11-21", "16:30"), attempt: vn("2026-11-21", "16:45"), connected: vn("2026-11-21", "16:45"), eng: { event_attended: true }, campaign: CMP.event, rule: RR.b2c, next: ["Gửi lịch khai giảng", vn("2026-11-24", "09:00")] },
  { id: LEAD.l109, n: 109, kind: "b2c", name: "Trương Mỹ Linh", email: "mylinh@mail.example", phone: "0933 000 109", region: "TP.HCM", source: "form", system: "website_form", ext: "wf-20261122-21", received: vn("2026-11-22", "21:15"), need: "Muốn học AI cho kinh doanh mỹ phẩm", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "verifying", assigned: vn("2026-11-22", "21:16"), accepted: vn("2026-11-23", "08:41"), attempt: vn("2026-11-23", "08:55"), qual: { goal: "unknown" }, utm: UTM_FB, campaign: CMP.fbCourse, rule: RR.b2c, next: ["Gọi lại sau 14:00", vn("2026-11-23", "14:00")] },
  { id: LEAD.l110, n: 110, kind: "b2b", name: "Vương Quốc Khánh", org: "Công ty Khánh Hưng", title: "Giám đốc", email: "khanh.vuong@khanhhung.example", phone: "0923 000 110", region: "TP.HCM", source: "form", system: "website_form", ext: "wf-20261123-03", received: vn("2026-11-23", "09:21"), need: "Coaching AI cho ban giám đốc", product: PRD.coachingAi, team: TEAM.b2b, owner: "minhanh", status: "assigned", assigned: vn("2026-11-23", "09:22"), qual: { decision_role: "decision_maker", company_size: "10-50" }, utm: UTM_GOOGLE, campaign: CMP.aiB2b, rule: RR.b2b },
  { id: LEAD.l111, n: 111, kind: "b2b", name: "Lò Thị Mai", org: "Công ty Mai Phát", title: "Trưởng phòng Kinh doanh", email: "mai.lo@maiphat.example", phone: "0924 000 111", region: "Hà Nội", source: "event", system: "event_checkin", ext: "ev-2111-077", received: vn("2026-11-23", "09:24"), need: "Workshop AI cho đội kinh doanh", product: PRD.workshop, team: TEAM.b2b, owner: "minhanh", status: "assigned", assigned: vn("2026-11-23", "09:25"), eng: { event_attended: true }, campaign: CMP.event, rule: RR.b2b },
  { id: LEAD.l112, n: 112, kind: "b2c", name: "Khách đăng ký qua Zalo OA", source: "connector", system: "zalo_form", ext: "zl-20261123-004", received: vn("2026-11-23", "08:05"), need: "Hỏi lịch khai giảng", status: "needs_info", queue: "Thiếu phương thức liên hệ hợp lệ: không có số điện thoại hoặc email. Chờ bổ sung, chưa chia cho sales." },
  { id: LEAD.l113, n: 113, kind: "b2c", name: "Hồ Thị Thu", email: "hothu@mail.example", phone: "0934 000 113", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261123-01", received: vn("2026-11-23", "08:50"), need: "Gia hạn cộng đồng doanh nhân", product: PRD.community, team: TEAM.b2c, status: "new", queue: "Không có nhân viên đủ điều kiện nhận: Ngọc Lan (phụ trách cộng đồng) đang nghỉ phép 23/11-27/11. Chờ trưởng nhóm chia tay.", duty: "hoa", rule: RR.b2cCommunity },
  { id: LEAD.l114, n: 114, kind: "b2b", name: "Kiều Văn Thắng", org: "Công ty Thắng Lợi", title: "Giám đốc", email: "thang.kieu@thangloi.example", phone: "0925 000 114", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261110-05", received: vn("2026-11-10", "11:00"), need: "Workshop AI cho quản lý cấp trung", product: PRD.workshop, team: TEAM.b2b, owner: "khanh", status: "verifying", assigned: vn("2026-11-10", "11:01"), accepted: vn("2026-11-10", "11:10"), attempt: vn("2026-11-10", "11:30"), connected: vn("2026-11-10", "11:30"), qual: { decision_role: "decision_maker", company_size: "50-200" }, utm: UTM_GOOGLE, campaign: CMP.aiB2b, rule: RR.b2b, next: ["Gửi đề xuất workshop", vn("2026-11-17", "10:00")] },
  { id: LEAD.l115, n: 115, kind: "b2c", name: "Cao Văn Lực", email: "vanluc@mail.example", phone: "0935 000 115", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261105-09", received: vn("2026-11-05", "09:00"), need: "Quan tâm nhưng chưa sắp xếp được lịch", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "nurturing", assigned: vn("2026-11-05", "09:01"), accepted: vn("2026-11-05", "09:05"), attempt: vn("2026-11-05", "09:20"), connected: vn("2026-11-05", "09:20"), qual: { goal: "Ứng dụng AI cho cửa hàng", schedule: "Sau Tết" }, utm: UTM_FB, campaign: CMP.fbCourse, rule: RR.b2c, reason: "Hẹn liên hệ lại sau Tết", next: ["Gửi lịch khai giảng tháng 2", vn("2027-01-20", "09:00")] },
  { id: LEAD.l116, n: 116, kind: "b2c", name: "Lead thử nghiệm form", email: "test@example.com", phone: "0900 000 116", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-test-001", received: vn("2026-11-18", "08:00"), team: TEAM.b2c, owner: "duc", status: "unqualified", assigned: vn("2026-11-18", "08:01"), test: true, reason: "Bản ghi kiểm thử form, loại khỏi báo cáo", rule: RR.b2c },
  { id: LEAD.l117, n: 117, kind: "b2c", name: "Nguyễn Mai Hương", email: "maihuong@mail.example", phone: "0983 000 903", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261118-04", received: vn("2026-11-18", "13:30"), need: "Học AI cho kinh doanh thời trang online", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "converted", assigned: vn("2026-11-18", "13:31"), accepted: vn("2026-11-18", "13:40"), attempt: vn("2026-11-18", "13:55"), connected: vn("2026-11-18", "13:55"), qual: { goal: "Tự động hoá chăm sóc khách", fit: "Phù hợp" }, eng: { replied: true, pricing_page_views: 2 }, utm: UTM_FB, campaign: CMP.fbCourse, convert: { customer: CUS.maiHuong, contact: CON.maiHuong, opp: OPP.o203, at: vn("2026-11-19", "10:00"), by: "thao" }, rule: RR.b2c },
  { id: LEAD.l118, n: 118, kind: "b2c", name: "Lê Quốc Bảo", email: "quocbao@mail.example", phone: "0982 000 902", region: "TP.HCM", source: "event", system: "event_checkin", ext: "ev-1011-008", received: vn("2026-11-10", "17:00"), need: "Nâng kỹ năng chốt sale", product: PRD.tenX, team: TEAM.b2c, owner: "duc", status: "converted", assigned: vn("2026-11-11", "08:30"), accepted: vn("2026-11-11", "08:35"), attempt: vn("2026-11-11", "08:50"), connected: vn("2026-11-11", "08:50"), qual: { goal: "Chốt sale tốt hơn", fit: "Phù hợp" }, eng: { event_attended: true, replied: true }, convert: { customer: CUS.quocBao, contact: CON.quocBao, opp: OPP.o202, at: vn("2026-11-12", "09:00"), by: "duc" }, rule: RR.b2c },
  { id: LEAD.l119, n: 119, kind: "b2c", name: "Trần Hoàng Yến", email: "hoangyen@mail.example", phone: "0981 000 901", region: "Hà Nội", source: "form", system: "website_form", ext: "wf-20261027-12", received: vn("2026-10-27", "20:30"), need: "Ứng dụng AI cho spa", product: PRD.aiOwner, team: TEAM.b2c, owner: "thao", status: "converted", assigned: vn("2026-10-27", "20:31"), accepted: vn("2026-10-28", "08:35"), attempt: vn("2026-10-28", "08:45"), connected: vn("2026-10-28", "08:45"), qual: { goal: "Marketing cho spa", fit: "Phù hợp" }, eng: { replied: true }, utm: { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "khoa-ai-t10" }, campaign: CMP.fbCourse, convert: { customer: CUS.hoangYen, contact: CON.hoangYen, opp: OPP.o201, at: vn("2026-10-28", "15:00"), by: "thao" }, rule: RR.b2c }
];

export function leadTables(): Record<string, Row[]> {
  const rs = { version: 1, fit_max: 60, engagement_max: 40, rules: DEFAULT_SCORE_RULES };
  const leads: Row[] = [];
  const lead_events: Row[] = [];
  const lead_owner_history: Row[] = [];
  const touchpoints: Row[] = [];
  for (const l of LEADS) {
    const ph = normalizePhone(l.phone);
    const em = normalizeEmail(l.email);
    const base = { kind: l.kind, source: l.source, product_interest: l.product ?? null, need: l.need ?? null, region: l.region ?? null, qualification: l.qual ?? {}, engagement: l.eng ?? {} };
    const sc = l.status === "needs_info" ? null : scoreLead(leadFacts(base), rs, LEAD_FACT_LABELS);
    const acceptDue = l.assigned ? addBusinessMinutes(l.assigned, 15, CALENDAR) : null;
    const attemptDue = l.assigned ? addBusinessMinutes(l.assigned, 30, CALENDAR) : null;
    const scoredAt = l.received;
    const utm = l.utm ?? {};
    const utmNorm = Object.fromEntries(Object.entries(utm).map(([k, v]) => [k, fold(v).replace(/\s+/g, "-")]));
    leads.push({
      id: l.id, tenant_id: T, code: `LD-${l.n}`, kind: l.kind, full_name: l.name, org_name: l.org ?? null, title: l.title ?? null, email: l.email ?? null, email_norm: em.normalized, phone: ph.e164 ? l.phone : null, phone_norm: ph.e164, phone_raw: l.phone ?? null,
      region: l.region ?? null, source: l.source, source_system: l.system, external_id: l.ext ?? null, raw_source_ref: l.ext ? `raw/${l.system}/${l.ext}` : null, captured_at: l.received, received_at: l.received, created_by: l.source === "manual" || l.source === "referral" ? M(l.owner ?? "hoa") : null, import_batch_id: null,
      need: l.need ?? null, product_interest: l.product ?? null, team_id: l.team ?? null, owner_id: l.owner ? M(l.owner) : null, status: l.status, status_reason: l.reason ?? null, queue_reason: l.queue ?? null, duty_member_id: l.duty ? M(l.duty) : null, routing_rule_id: l.rule ?? null,
      qualification: l.qual ?? {}, qualified_at: ["qualified", "converted"].includes(l.status) ? (l.convert?.at ?? l.connected ?? null) : null, qualified_by: ["qualified", "converted"].includes(l.status) && l.owner ? M(l.owner) : null,
      next_action: l.next?.[0] ?? null, next_action_due_at: l.next?.[1] ?? null,
      score: sc?.score ?? null, score_fit: sc?.fit ?? null, score_engagement: sc?.engagement ?? null, score_version: sc ? 1 : null, score_reasons: sc?.reasons ?? [], score_missing: sc?.missing ?? [], scored_at: sc ? scoredAt : null, engagement: l.eng ?? {},
      assigned_at: l.assigned ?? null, accept_due_at: acceptDue, accepted_at: l.accepted ?? null, first_attempt_due_at: attemptDue, first_attempt_at: l.attempt ?? null, first_connected_at: l.connected ?? null, sla_breached_at: null,
      converted_at: l.convert?.at ?? null, converted_by: l.convert ? M(l.convert.by) : null, converted_customer_id: l.convert?.customer ?? null, converted_contact_id: l.convert?.contact ?? null, converted_account_id: l.convert?.account ?? null, converted_opportunity_id: l.convert?.opp ?? null, conversion_key: l.convert ? `conv-${l.id}` : null,
      merged_into_id: null, is_test: Boolean(l.test), utm, utm_norm: utmNorm, campaign_id: l.campaign ?? null,
      first_touch: l.campaign ? { campaign_id: l.campaign, source: utm.utm_source ?? l.source, medium: utm.utm_medium ?? null, at: l.received } : null,
      last_touch: l.campaign ? { campaign_id: l.campaign, source: utm.utm_source ?? l.source, medium: utm.utm_medium ?? null, at: l.received } : null,
      search_text: fold(`LD-${l.n} ${l.name} ${l.org ?? ""} ${l.email ?? ""} ${ph.e164 ?? ""} ${l.phone ?? ""}`),
      created_at: l.received, updated_at: l.accepted ?? l.assigned ?? l.received, version: 1
    });
    lead_events.push({ id: `lev_${l.id}`, tenant_id: T, lead_id: l.id, source_system: l.system, external_id: l.ext ?? null, outcome: l.status === "needs_info" ? "queued_needs_info" : "created", payload_ref: l.ext ? `raw/${l.system}/${l.ext}` : null, payload_redacted: { fields: ["name", "phone", "email", "need"], note: "Payload gốc lưu có thời hạn, đã lọc bí mật" }, payload_expires_at: new Date(Date.parse(l.received) + 30 * 86_400_000).toISOString(), received_at: l.received, correlation_id: `trc_fx_${l.id}` });
    if (l.owner && l.assigned) lead_owner_history.push({ id: `loh_${l.id}_1`, tenant_id: T, lead_id: l.id, kind: "routed", from_owner_id: null, to_owner_id: M(l.owner), reason: l.rule ? "Chia theo quy tắc" : "Nhập tay", rule_id: l.rule ?? null, changed_by: "system", changed_at: l.assigned });
    if (l.owner && l.accepted) lead_owner_history.push({ id: `loh_${l.id}_2`, tenant_id: T, lead_id: l.id, kind: "accepted", from_owner_id: M(l.owner), to_owner_id: M(l.owner), reason: null, rule_id: null, changed_by: M(l.owner), changed_at: l.accepted });
    if (l.queue) lead_owner_history.push({ id: `loh_${l.id}_q`, tenant_id: T, lead_id: l.id, kind: "queued", from_owner_id: null, to_owner_id: null, reason: l.queue, rule_id: l.rule ?? null, changed_by: "system", changed_at: l.received });
    if (l.campaign) touchpoints.push({ id: `tp_${l.id}`, tenant_id: T, lead_id: l.id, customer_id: l.convert?.customer ?? null, campaign_id: l.campaign, kind: l.source === "event" ? "event_checkin" : "form_submit", utm, utm_norm: utmNorm, occurred_at: l.received, source_system: l.system });
  }
  // Lead của Beta (cùng số điện thoại với Phạm Văn An bên TAKI) để kiểm thử cách ly
  leads.push({ id: LEAD.beta1, tenant_id: BETA, code: "LD-101", kind: "b2c", full_name: "Khách Beta Một", org_name: null, title: null, email: "beta1@mail.example", email_norm: "beta1@mail.example", phone: "0912 000 101", phone_norm: "+84912000101", phone_raw: "0912 000 101", region: "Hà Nội", source: "form", source_system: "website_form", external_id: "wf-20261116-07", raw_source_ref: null, captured_at: vn("2026-11-01"), received_at: vn("2026-11-01"), created_by: null, import_batch_id: null, need: "Tư vấn", product_interest: "prd_beta_consult", team_id: TEAM.beta, owner_id: "mem_beta_thu", status: "converted", status_reason: null, queue_reason: null, duty_member_id: null, routing_rule_id: null, qualification: {}, qualified_at: vn("2026-11-01"), qualified_by: "mem_beta_thu", next_action: null, next_action_due_at: null, score: 40, score_fit: 20, score_engagement: 20, score_version: 1, score_reasons: [], score_missing: [], scored_at: vn("2026-11-01"), engagement: {}, assigned_at: vn("2026-11-01"), accept_due_at: null, accepted_at: vn("2026-11-01"), first_attempt_due_at: null, first_attempt_at: vn("2026-11-01"), first_connected_at: vn("2026-11-01"), sla_breached_at: null, converted_at: vn("2026-11-01"), converted_by: "mem_beta_thu", converted_customer_id: CUS.beta1, converted_contact_id: CON.beta1, converted_account_id: null, converted_opportunity_id: OPP.beta1, conversion_key: "conv-beta-1", merged_into_id: null, is_test: false, utm: {}, utm_norm: {}, campaign_id: null, first_touch: null, last_touch: null, search_text: fold("LD-101 Khách Beta Một beta1@mail.example +84912000101"), created_at: vn("2026-11-01"), updated_at: vn("2026-11-01"), version: 1 });
  // Gợi ý trùng: hai khách dùng chung điện thoại (gia đình) → chỉ gợi ý, không tự hợp nhất (AC04)
  const duplicate_candidates: Row[] = [
    { id: "dup_107_108", tenant_id: T, object_type: "lead", a_id: LEAD.l107, b_id: LEAD.l108, match_on: "phone", confidence: "low", shared_contact: true, status: "open", note: "Cùng số điện thoại, khác tên và email: có thể là người trong gia đình dùng chung số", created_at: vn("2026-11-22", "20:10"), resolved_by: null, resolved_at: null }
  ];
  const scoring_rule_sets: Row[] = [{ id: "srs_v1", tenant_id: T, version: 1, status: "active", fit_max: 60, engagement_max: 40, rules: DEFAULT_SCORE_RULES, note: "Bộ quy tắc khởi đầu (minh hoạ, cần giám đốc kinh doanh duyệt trước dùng thật)", created_by: M("trung"), created_at: vn("2026-11-01"), approved_by: M("trung"), activated_at: vn("2026-11-01") }];
  const routing_rules: Row[] = [
    { id: RR.b2cCommunity, tenant_id: T, name: "Cộng đồng doanh nhân → người phụ trách cộng đồng", priority: 5, active: true, conditions: { kind: "b2c", product_ids: [PRD.community] }, target_team_id: TEAM.b2c, strategy: "least_loaded", weights: {}, duty_member_id: M("hoa"), accept_minutes: 15, first_contact_minutes: 30, keep_existing_relationship: true, cursor: 0, approved_by: M("trung"), effective_from: vn("2026-11-01"), created_by: M("hoa"), created_at: vn("2026-11-01"), updated_at: vn("2026-11-01"), version: 1 },
    { id: RR.b2b, tenant_id: T, name: "Lead doanh nghiệp → Sales doanh nghiệp", priority: 10, active: true, conditions: { kind: "b2b" }, target_team_id: TEAM.b2b, strategy: "weighted_round_robin", weights: { [M("minhanh")]: 2, [M("tuan")]: 2, [M("khanh")]: 1 }, duty_member_id: M("hung"), accept_minutes: 15, first_contact_minutes: 30, keep_existing_relationship: true, cursor: 7, approved_by: M("trung"), effective_from: vn("2026-11-01"), created_by: M("hung"), created_at: vn("2026-11-01"), updated_at: vn("2026-11-01"), version: 1 },
    { id: RR.b2c, tenant_id: T, name: "Lead khoá học → Sales khoá học", priority: 20, active: true, conditions: { kind: "b2c" }, target_team_id: TEAM.b2c, strategy: "weighted_round_robin", weights: { [M("thao")]: 1, [M("duc")]: 1, [M("lan")]: 1 }, duty_member_id: M("hoa"), accept_minutes: 15, first_contact_minutes: 30, keep_existing_relationship: true, cursor: 12, approved_by: M("trung"), effective_from: vn("2026-11-01"), created_by: M("hoa"), created_at: vn("2026-11-01"), updated_at: vn("2026-11-01"), version: 1 }
  ];
  return { leads, lead_events, lead_owner_history, touchpoints, duplicate_candidates, scoring_rule_sets, routing_rules };
}

// ---------------- Cơ hội ----------------

interface OppSpec { id: string; code: string; name: string; customer: string; contact: string; account?: string; pipeline: string; stage: string; owner: string; team: string; product: string; need: string; amount: string; close: string; next?: [string, string]; dm?: string; dmState?: string; status: "open" | "won" | "lost"; closed?: string; agreed?: string; reason?: string; note?: string; lead?: string; created: string; stageAt: string; history: [string, string][]; reply?: string; original?: string }

export const OPPORTUNITIES: OppSpec[] = [
  { id: OPP.o101, code: "OPP-101", name: "Coaching AI", customer: CUS.haiDang, contact: CON.haiDang, account: ACC.haiDang, pipeline: PL.b2b, stage: STG.b2bWon, owner: "minhanh", team: TEAM.b2b, product: PRD.coachingAi, need: "Đào tạo 20 quản lý ứng dụng AI", amount: "75000000", close: "2026-11-10", dm: CON.haiDang, dmState: "known", status: "won", closed: vn("2026-11-10", "16:00"), agreed: "75000000", lead: LEAD.l120, created: vn("2026-09-15", "11:00"), stageAt: vn("2026-11-10", "16:00"), history: [[STG.b2bDiscovery, vn("2026-09-15", "11:00")], [STG.b2bQualified, vn("2026-09-18")], [STG.b2bSolution, vn("2026-09-22")], [STG.b2bQuote, vn("2026-09-26")], [STG.b2bNegotiation, vn("2026-10-20")], [STG.b2bWon, vn("2026-11-10", "16:00")]] },
  { id: OPP.o102, code: "OPP-102", name: "Coaching AI", customer: CUS.minhAn, contact: CON.an, account: ACC.minhAn, pipeline: PL.b2b, stage: STG.b2bQuote, owner: "minhanh", team: TEAM.b2b, product: PRD.coachingAi, need: "Chuẩn hoá quy trình sales và đào tạo đội ngũ dùng AI", amount: "80000000", close: "2026-11-30", next: ["Duyệt báo giá Q-102 / v3", vn("2026-11-23", "11:00")], dm: CON.an, dmState: "known", status: "open", lead: LEAD.l101, created: vn("2026-11-17", "10:00"), stageAt: vn("2026-11-18", "16:30"), history: [[STG.b2bDiscovery, vn("2026-11-17", "10:00")], [STG.b2bQualified, vn("2026-11-17", "15:00")], [STG.b2bSolution, vn("2026-11-18", "09:00")], [STG.b2bQuote, vn("2026-11-18", "16:30")]], reply: vn("2026-11-22", "17:10") },
  { id: OPP.o103, code: "OPP-103", name: "Workshop AI nội bộ", customer: CUS.thanhCong, contact: CON.thanhCong, account: ACC.thanhCong, pipeline: PL.b2b, stage: STG.b2bWon, owner: "tuan", team: TEAM.b2b, product: PRD.workshop, need: "Workshop AI cho 40 nhân viên văn phòng", amount: "25000000", close: "2026-11-18", dm: CON.thanhCong, dmState: "known", status: "won", closed: vn("2026-11-18", "10:30"), agreed: "25000000", created: vn("2026-10-20"), stageAt: vn("2026-11-18", "10:30"), history: [[STG.b2bDiscovery, vn("2026-10-20")], [STG.b2bSolution, vn("2026-10-28")], [STG.b2bQuote, vn("2026-11-05")], [STG.b2bWon, vn("2026-11-18", "10:30")]] },
  { id: OPP.o104, code: "OPP-104", name: "Triển khai AI Agent", customer: CUS.anPhat, contact: CON.phat, account: ACC.anPhat, pipeline: PL.b2b, stage: STG.b2bSolution, owner: "minhanh", team: TEAM.b2b, product: PRD.aiAgent, need: "Agent tổng hợp báo cáo công trường", amount: "150000000", close: "2026-12-20", next: ["Gửi đề xuất giải pháp", vn("2026-11-20", "17:00")], dm: CON.phat, dmState: "known", status: "open", created: vn("2026-10-28"), stageAt: vn("2026-11-04"), history: [[STG.b2bDiscovery, vn("2026-10-28")], [STG.b2bQualified, vn("2026-10-30")], [STG.b2bSolution, vn("2026-11-04")]], reply: vn("2026-11-10", "09:00") },
  { id: OPP.o105, code: "OPP-105", name: "Coaching AI", customer: CUS.binhMinh, contact: CON.binh, account: ACC.binhMinh, pipeline: PL.b2b, stage: STG.b2bDiscovery, owner: "minhanh", team: TEAM.b2b, product: PRD.coachingAi, need: "Tìm hiểu coaching AI cho đội bán lẻ", amount: "80000000", close: "2026-12-31", next: ["Họp discovery với Công ty Bình Minh", vn("2026-11-23", "14:00")], dmState: "unknown_declared", status: "open", lead: LEAD.l102, created: vn("2026-11-21", "16:30"), stageAt: vn("2026-11-21", "16:30"), history: [[STG.b2bDiscovery, vn("2026-11-21", "16:30")]] },
  { id: OPP.o106, code: "OPP-106", name: "Coaching AI", customer: CUS.saoViet, contact: CON.saoViet, account: ACC.saoViet, pipeline: PL.b2b, stage: STG.b2bLost, owner: "tuan", team: TEAM.b2b, product: PRD.coachingAi, need: "Coaching AI cho đội 8 người", amount: "80000000", close: "2026-11-15", status: "lost", closed: vn("2026-11-12", "15:00"), reason: "price", note: "Khách thấy giá vượt ngân sách năm nay, hẹn xem lại quý 2/2027", created: vn("2026-10-05"), stageAt: vn("2026-11-12", "15:00"), history: [[STG.b2bDiscovery, vn("2026-10-05")], [STG.b2bQualified, vn("2026-10-10")], [STG.b2bSolution, vn("2026-10-20")], [STG.b2bLost, vn("2026-11-12", "15:00")]] },
  { id: OPP.o107, code: "OPP-107", name: "Workshop AI nội bộ", customer: CUS.dongA, contact: CON.dongA, account: ACC.dongA, pipeline: PL.b2b, stage: STG.b2bQualified, owner: "khanh", team: TEAM.b2b, product: PRD.workshop, need: "Workshop AI cho khối văn phòng", amount: "25000000", close: "2026-12-10", next: ["Gửi lịch workshop", vn("2026-11-16", "10:00")], status: "open", created: vn("2026-11-02"), stageAt: vn("2026-11-06"), history: [[STG.b2bDiscovery, vn("2026-11-02")], [STG.b2bQualified, vn("2026-11-06")]] },
  { id: OPP.o108, code: "OPP-108", name: "Workshop AI cho đội kinh doanh", customer: CUS.minhAn, contact: CON.trang, account: ACC.minhAn, pipeline: PL.b2b, stage: STG.b2bDiscovery, owner: "minhanh", team: TEAM.b2b, product: PRD.workshop, need: "Nhu cầu độc lập: workshop 1 ngày cho chi nhánh TP.HCM", amount: "25000000", close: "2027-01-15", next: ["Khảo sát số người tham dự chi nhánh", vn("2026-11-26", "10:00")], status: "open", created: vn("2026-11-20", "10:00"), stageAt: vn("2026-11-20", "10:00"), history: [[STG.b2bDiscovery, vn("2026-11-20", "10:00")]] },
  { id: OPP.o109, code: "OPP-109", name: "Triển khai AI Agent", customer: CUS.vietLong, contact: CON.vietLong, account: ACC.vietLong, pipeline: PL.b2b, stage: STG.b2bNegotiation, owner: "tuan", team: TEAM.b2b, product: PRD.aiAgent, need: "Agent chăm sóc đại lý", amount: "150000000", close: "2026-12-15", next: ["Chốt điều khoản thanh toán", vn("2026-11-25", "15:00")], dm: CON.vietLong, dmState: "known", status: "open", created: vn("2026-10-12"), stageAt: vn("2026-11-19"), history: [[STG.b2bDiscovery, vn("2026-10-12")], [STG.b2bQualified, vn("2026-10-15")], [STG.b2bSolution, vn("2026-10-25")], [STG.b2bQuote, vn("2026-11-10")], [STG.b2bNegotiation, vn("2026-11-19")]], reply: vn("2026-11-21", "11:00") },
  { id: OPP.o190, code: "OPP-090", name: "Thành viên cộng đồng 12 tháng", customer: CUS.minhChau, contact: CON.minhChau, pipeline: PL.b2c, stage: STG.b2cWon, owner: "thao", team: TEAM.b2c, product: PRD.community, need: "Tham gia cộng đồng doanh nhân", amount: "6000000", close: "2025-12-10", status: "won", closed: vn("2025-12-10", "10:00"), agreed: "6000000", created: vn("2025-11-20"), stageAt: vn("2025-12-10", "10:00"), history: [[STG.b2cVerify, vn("2025-11-20")], [STG.b2cWon, vn("2025-12-10", "10:00")]] },
  { id: OPP.o201, code: "OPP-201", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", customer: CUS.hoangYen, contact: CON.hoangYen, pipeline: PL.b2c, stage: STG.b2cWon, owner: "thao", team: TEAM.b2c, product: PRD.aiOwner, need: "Marketing cho spa bằng AI", amount: "12000000", close: "2026-11-05", status: "won", closed: vn("2026-11-05", "11:00"), agreed: "12000000", lead: LEAD.l119, created: vn("2026-10-28", "15:00"), stageAt: vn("2026-11-05", "11:00"), history: [[STG.b2cVerify, vn("2026-10-28", "15:00")], [STG.b2cConsult, vn("2026-10-29")], [STG.b2cProposal, vn("2026-10-31")], [STG.b2cDecision, vn("2026-11-02")], [STG.b2cWon, vn("2026-11-05", "11:00")]] },
  { id: OPP.o202, code: "OPP-202", name: "Khoá 10X Sales", customer: CUS.quocBao, contact: CON.quocBao, pipeline: PL.b2c, stage: STG.b2cWon, owner: "duc", team: TEAM.b2c, product: PRD.tenX, need: "Nâng kỹ năng chốt sale", amount: "9000000", close: "2026-11-20", status: "won", closed: vn("2026-11-20", "17:00"), agreed: "9000000", lead: LEAD.l118, created: vn("2026-11-12", "09:00"), stageAt: vn("2026-11-20", "17:00"), history: [[STG.b2cVerify, vn("2026-11-12", "09:00")], [STG.b2cConsult, vn("2026-11-13")], [STG.b2cProposal, vn("2026-11-16")], [STG.b2cDecision, vn("2026-11-18")], [STG.b2cWon, vn("2026-11-20", "17:00")]] },
  { id: OPP.o203, code: "OPP-203", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", customer: CUS.maiHuong, contact: CON.maiHuong, pipeline: PL.b2c, stage: STG.b2cConsult, owner: "thao", team: TEAM.b2c, product: PRD.aiOwner, need: "Tự động hoá chăm sóc khách cho shop thời trang", amount: "12000000", close: "2026-11-30", next: ["Tư vấn lộ trình học qua điện thoại", vn("2026-11-23", "16:00")], status: "open", lead: LEAD.l117, created: vn("2026-11-19", "10:00"), stageAt: vn("2026-11-20", "09:00"), history: [[STG.b2cVerify, vn("2026-11-19", "10:00")], [STG.b2cConsult, vn("2026-11-20", "09:00")]] },
  { id: OPP.o204, code: "OPP-204", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", customer: CUS.tuanKiet, contact: CON.tuanKiet, pipeline: PL.b2c, stage: STG.b2cProposal, owner: "duc", team: TEAM.b2c, product: PRD.aiOwner, need: "Ứng dụng AI cho chuỗi quán cà phê", amount: "12000000", close: "2026-11-28", next: ["Gửi báo giá ưu đãi nhóm 2 người", vn("2026-11-24", "10:00")], status: "open", created: vn("2026-11-14"), stageAt: vn("2026-11-18"), history: [[STG.b2cVerify, vn("2026-11-14")], [STG.b2cConsult, vn("2026-11-15")], [STG.b2cProposal, vn("2026-11-18")]] },
  { id: OPP.o205, code: "OPP-205", name: "Khoá 10X Sales", customer: CUS.ngocAnh, contact: CON.ngocAnh, pipeline: PL.b2c, stage: STG.b2cLost, owner: "thao", team: TEAM.b2c, product: PRD.tenX, need: "Kỹ năng bán hàng", amount: "9000000", close: "2026-11-15", status: "lost", closed: vn("2026-11-15", "10:00"), reason: "timing", note: "Khách bận dự án cuối năm, hẹn liên hệ lại tháng 3/2027", created: vn("2026-10-30"), stageAt: vn("2026-11-15", "10:00"), history: [[STG.b2cVerify, vn("2026-10-30")], [STG.b2cConsult, vn("2026-11-02")], [STG.b2cLost, vn("2026-11-15", "10:00")]] }
];

export function opportunityTables(): Record<string, Row[]> {
  const prob = (stage: string) => STAGES.find((s) => s.id === stage)?.prob ?? "0";
  const opportunities: Row[] = OPPORTUNITIES.map((o) => ({
    id: o.id, tenant_id: T, code: o.code, name: o.name, customer_id: o.customer, contact_id: o.contact, account_id: o.account ?? null, pipeline_id: o.pipeline, stage_id: o.stage, owner_id: M(o.owner), team_id: o.team, product_interest: o.product, need: o.need,
    amount: o.amount, currency: "VND", expected_close_date: o.close, next_action: o.next?.[0] ?? null, next_action_due_at: o.next?.[1] ?? null, decision_maker_contact_id: o.dm ?? null, decision_maker_state: o.dmState ?? null,
    status: o.status, agreed_amount: o.agreed ?? null, closed_at: o.closed ?? null, close_reason_code: o.reason ?? null, close_note: o.note ?? null, competitor: null,
    won_evidence: o.status === "won" ? { kind: "quote_accepted", quote_id: `quo_${o.code.slice(4)}`.replace("quo_090", "quo_190") } : null,
    stage_entered_at: o.stageAt, last_activity_at: o.next?.[1] && o.next[1] < vn("2026-11-23", "09:30") ? o.next[1] : o.stageAt, last_customer_reply_at: o.reply ?? null, source_lead_id: o.lead ?? null, original_opportunity_id: o.original ?? null, renewal_reason: null, is_test: false,
    search_text: fold(`${o.code} ${o.name} ${CUSTOMERS.find((c) => c.id === o.customer)?.name ?? ""}`), created_by: M(o.owner), created_at: o.created, updated_at: o.stageAt, version: o.history.length
  }));
  opportunities.push({ id: OPP.beta1, tenant_id: BETA, code: "OPP-101", name: "Tư vấn Beta", customer_id: CUS.beta1, contact_id: CON.beta1, account_id: null, pipeline_id: "pl_beta", stage_id: "stg_beta_open", owner_id: "mem_beta_thu", team_id: TEAM.beta, product_interest: "prd_beta_consult", need: "Tư vấn", amount: "30000000", currency: "VND", expected_close_date: "2026-12-01", next_action: "Gọi lại", next_action_due_at: vn("2026-11-24"), decision_maker_contact_id: null, decision_maker_state: null, status: "open", agreed_amount: null, closed_at: null, close_reason_code: null, close_note: null, competitor: null, won_evidence: null, stage_entered_at: vn("2026-11-01"), last_activity_at: vn("2026-11-01"), last_customer_reply_at: null, source_lead_id: LEAD.beta1, original_opportunity_id: null, renewal_reason: null, is_test: false, search_text: fold("OPP-101 Tư vấn Beta Khách Beta Một"), created_by: "mem_beta_thu", created_at: vn("2026-11-01"), updated_at: vn("2026-11-01"), version: 1 });
  const opportunity_stage_history: Row[] = [];
  for (const o of OPPORTUNITIES) {
    o.history.forEach(([stage, at], i) => opportunity_stage_history.push({ id: `osh_${o.id}_${i + 1}`, tenant_id: T, opportunity_id: o.id, from_stage_id: i ? o.history[i - 1][0] : null, to_stage_id: stage, amount: o.amount, probability: prob(stage), changed_by: M(o.owner), changed_at: at, note: i ? null : "Tạo cơ hội" }));
  }
  const closureId: Record<string, string> = { [OPP.o101]: CLO.o101, [OPP.o103]: CLO.o103, [OPP.o106]: CLO.o106, [OPP.o190]: CLO.o190, [OPP.o201]: CLO.o201, [OPP.o202]: CLO.o202, [OPP.o205]: CLO.o205 };
  const opportunity_closures: Row[] = OPPORTUNITIES.filter((o) => o.status !== "open").map((o) => ({
    id: closureId[o.id], tenant_id: T, opportunity_id: o.id, outcome: o.status, amount: o.status === "won" ? o.agreed : o.amount, currency: "VND", reason_code: o.reason ?? null, note: o.note ?? (o.status === "won" ? "Khách đã chấp nhận báo giá" : null), competitor: null,
    evidence: o.status === "won" ? { kind: "quote_accepted", quote_code: `Q-${o.code.slice(4)}` } : null, opportunity_version: o.history.length, closed_by: M(o.owner), closed_at: o.closed
  }));
  return { opportunities, opportunity_stage_history, opportunity_closures };
}

// ---------------- Báo giá ----------------

function line(product: (typeof PRODUCTS)[number], version: number, price: string, qty = "1"): QuoteLineInput {
  return { product_id: product.id, product_version: version, product_name: product.name, quantity: qty, unit_price: price, line_discount_pct: null, line_discount_amount: null, tax_rate: product.tax, tax_configured: Boolean(product.tax) };
}

interface QvSpec { id: string; quote: string; no: number; status: string; lines: QuoteLineInput[]; orderPct?: string; validUntil: string; prepared: string; created: string; submitted?: string; approved?: string; issued?: string; accepted?: string; tier: "none" | "team_lead" | "sales_director"; reason?: string; supersedes?: string }

export function quoteTables(): Record<string, Row[]> {
  const P = (id: string) => PRODUCTS.find((p) => p.id === id)!;
  const quoteSpecs = [
    { id: QUO.q101, code: "Q-101", opp: OPP.o101, customer: CUS.haiDang, owner: "minhanh", created: vn("2026-09-25"), current: QV.q101v1 },
    { id: QUO.q102, code: "Q-102", opp: OPP.o102, customer: CUS.minhAn, owner: "minhanh", created: vn("2026-11-17", "15:00"), current: QV.q102v3 },
    { id: QUO.q103, code: "Q-103", opp: OPP.o103, customer: CUS.thanhCong, owner: "tuan", created: vn("2026-11-04"), current: QV.q103v1 },
    { id: QUO.q109, code: "Q-109", opp: OPP.o109, customer: CUS.vietLong, owner: "tuan", created: vn("2026-11-08"), current: QV.q109v1 },
    { id: QUO.q190, code: "Q-090", opp: OPP.o190, customer: CUS.minhChau, owner: "thao", created: vn("2025-12-05"), current: QV.q190v1 },
    { id: QUO.q201, code: "Q-201", opp: OPP.o201, customer: CUS.hoangYen, owner: "thao", created: vn("2026-10-31"), current: QV.q201v1 },
    { id: QUO.q202, code: "Q-202", opp: OPP.o202, customer: CUS.quocBao, owner: "duc", created: vn("2026-11-16"), current: QV.q202v1 },
    { id: QUO.q204, code: "Q-204", opp: OPP.o204, customer: CUS.tuanKiet, owner: "duc", created: vn("2026-11-18"), current: QV.q204v1 }
  ];
  const versions: QvSpec[] = [
    { id: QV.q101v1, quote: QUO.q101, no: 1, status: "accepted", lines: [line(P(PRD.coachingAi), 1, "75000000")], validUntil: "2026-11-30", prepared: "minhanh", created: vn("2026-09-25"), submitted: vn("2026-09-25", "15:00"), approved: vn("2026-09-25", "15:00"), issued: vn("2026-09-26", "09:00"), accepted: vn("2026-11-09", "16:00"), tier: "none" },
    { id: QV.q102v1, quote: QUO.q102, no: 1, status: "superseded", lines: [line(P(PRD.coachingAi), 2, "80000000")], validUntil: "2026-12-05", prepared: "minhanh", created: vn("2026-11-17", "15:00"), tier: "none" },
    { id: QV.q102v2, quote: QUO.q102, no: 2, status: "issued", lines: [line(P(PRD.coachingAi), 2, "80000000")], orderPct: "5", validUntil: "2026-12-05", prepared: "minhanh", created: vn("2026-11-18", "14:00"), submitted: vn("2026-11-18", "15:00"), approved: vn("2026-11-18", "15:00"), issued: vn("2026-11-18", "16:00"), tier: "none", reason: "Ưu đãi khách đăng ký trong tháng 11", supersedes: QV.q102v1 },
    { id: QV.q102v3, quote: QUO.q102, no: 3, status: "pending_approval", lines: [line(P(PRD.coachingAi), 2, "80000000")], orderPct: "10", validUntil: "2026-12-05", prepared: "minhanh", created: vn("2026-11-22", "15:40"), submitted: vn("2026-11-22", "16:00"), tier: "team_lead", reason: "Khách cam kết 25 học viên và thanh toán 50% trước khai giảng", supersedes: QV.q102v2 },
    { id: QV.q103v1, quote: QUO.q103, no: 1, status: "accepted", lines: [line(P(PRD.workshop), 1, "25000000")], validUntil: "2026-11-30", prepared: "tuan", created: vn("2026-11-04"), submitted: vn("2026-11-04", "15:00"), approved: vn("2026-11-04", "15:00"), issued: vn("2026-11-05", "09:00"), accepted: vn("2026-11-17", "17:00"), tier: "none" },
    { id: QV.q109v1, quote: QUO.q109, no: 1, status: "approved", lines: [line(P(PRD.aiAgent), 1, "150000000")], orderPct: "18", validUntil: "2026-12-10", prepared: "tuan", created: vn("2026-11-08"), submitted: vn("2026-11-08", "16:00"), approved: vn("2026-11-10", "09:00"), tier: "sales_director", reason: "Dự án tham chiếu ngành sản xuất, khách ký 2 giai đoạn" },
    { id: QV.q190v1, quote: QUO.q190, no: 1, status: "accepted", lines: [line(P(PRD.community), 1, "6000000")], validUntil: "2025-12-31", prepared: "thao", created: vn("2025-12-05"), submitted: vn("2025-12-05", "10:00"), approved: vn("2025-12-05", "10:00"), issued: vn("2025-12-05", "11:00"), accepted: vn("2025-12-09", "20:00"), tier: "none" },
    { id: QV.q201v1, quote: QUO.q201, no: 1, status: "accepted", lines: [line(P(PRD.aiOwner), 1, "12000000")], validUntil: "2026-11-15", prepared: "thao", created: vn("2026-10-31"), submitted: vn("2026-10-31", "10:00"), approved: vn("2026-10-31", "10:00"), issued: vn("2026-10-31", "10:30"), accepted: vn("2026-11-04", "21:00"), tier: "none" },
    { id: QV.q202v1, quote: QUO.q202, no: 1, status: "accepted", lines: [line(P(PRD.tenX), 1, "9000000")], validUntil: "2026-11-30", prepared: "duc", created: vn("2026-11-16"), submitted: vn("2026-11-16", "10:00"), approved: vn("2026-11-16", "10:00"), issued: vn("2026-11-16", "11:00"), accepted: vn("2026-11-20", "16:30"), tier: "none" },
    { id: QV.q204v1, quote: QUO.q204, no: 1, status: "draft", lines: [line(P(PRD.aiOwner), 1, "12000000", "2")], orderPct: "5", validUntil: "2026-11-30", prepared: "duc", created: vn("2026-11-18", "15:00"), tier: "none", reason: "Ưu đãi đăng ký nhóm 2 người" }
  ];
  const quotes: Row[] = quoteSpecs.map((q) => ({ id: q.id, tenant_id: T, code: q.code, opportunity_id: q.opp, customer_id: q.customer, currency: "VND", owner_id: M(q.owner), current_version_id: q.current, created_at: q.created, updated_at: q.created, version: 1 }));
  const quote_versions: Row[] = [];
  const quote_lines: Row[] = [];
  for (const v of versions) {
    const r = calculateQuote({ currency: "VND", lines: v.lines, order_discount_pct: v.orderPct ?? null });
    const hash = quoteContentHash({ currency: "VND", lines: v.lines, order_discount_pct: v.orderPct ?? null, valid_until: v.validUntil, payment_terms: "Thanh toán 50% khi ký, 50% trước buổi cuối", terms: "Điều khoản minh hoạ (mô phỏng)" });
    quote_versions.push({
      id: v.id, tenant_id: T, quote_id: v.quote, version_no: v.no, status: v.status, currency: "VND", order_discount_pct: v.orderPct ?? null, order_discount_amount: null, subtotal: r.subtotal, discount_total: r.discount_total, discount_pct: r.discount_pct, net_before_tax: r.net_before_tax,
      tax_state: r.tax_state, tax_amount: r.tax_amount, total: r.total, valid_until: v.validUntil, payment_terms: "Thanh toán 50% khi ký, 50% trước buổi cuối", terms: "Điều khoản minh hoạ (mô phỏng)", discount_reason: v.reason ?? null, approval_tier: v.tier, content_hash: hash,
      prepared_by: M(v.prepared), submitted_at: v.submitted ?? null, approved_at: v.approved ?? null, issued_at: v.issued ?? null, issued_by: v.issued ? M(v.prepared) : null, accepted_at: v.accepted ?? null, acceptance_evidence: v.accepted ? { kind: "customer_email", note: "Email xác nhận của khách (mô phỏng)", at: v.accepted } : null,
      cancelled_reason: null, supersedes_version_id: v.supersedes ?? null, created_at: v.created, updated_at: v.accepted ?? v.issued ?? v.submitted ?? v.created, version: 1
    });
    r.lines.forEach((l, i) => quote_lines.push({ id: `ql_${v.id}_${i + 1}`, tenant_id: T, quote_version_id: v.id, line_no: l.line_no, product_id: l.product_id, product_version: l.product_version, product_name: l.product_name, unit: P(l.product_id).unit, quantity: l.quantity, unit_price: l.unit_price, line_discount_pct: null, line_discount_amount: null, line_subtotal: l.line_subtotal, line_discount: l.line_discount, order_discount_alloc: l.order_discount_alloc, line_net: l.line_net, tax_state: l.tax_state, tax_rate: l.tax_rate, line_tax: l.line_tax }));
  }
  const v3 = quote_versions.find((x) => x.id === QV.q102v3)!;
  const v109 = quote_versions.find((x) => x.id === QV.q109v1)!;
  const approval_requests: Row[] = [
    { id: APR.q102v3, tenant_id: T, object_type: "quote_version", object_id: QV.q102v3, quote_id: QUO.q102, opportunity_id: OPP.o102, entity_version: 3, content_hash: v3.content_hash, tier: "team_lead", title: "Q-102 / v3 · Công ty Minh An · giảm 10%", summary: { list: "80000000", discount: "8000000", net_before_tax: "72000000", discount_pct: "10" }, reason: v3.discount_reason, requested_by: M("minhanh"), requested_at: vn("2026-11-22", "16:00"), approver_member_ids: [M("hung"), M("trung")], approver_role: "team_lead", status: "pending", decided_by: null, decided_at: null, decision_reason: null, invalidated_reason: null, due_at: vn("2026-11-23", "11:00"), version: 1 },
    { id: APR.q109v1, tenant_id: T, object_type: "quote_version", object_id: QV.q109v1, quote_id: QUO.q109, opportunity_id: OPP.o109, entity_version: 1, content_hash: v109.content_hash, tier: "sales_director", title: "Q-109 / v1 · Công ty Việt Long · giảm 18%", summary: { list: "150000000", discount: "27000000", net_before_tax: "123000000", discount_pct: "18" }, reason: v109.discount_reason, requested_by: M("tuan"), requested_at: vn("2026-11-08", "16:00"), approver_member_ids: [M("trung")], approver_role: "sales_director", status: "approved", decided_by: M("trung"), decided_at: vn("2026-11-10", "09:00"), decision_reason: "Đồng ý do dự án tham chiếu; giữ điều khoản thanh toán 2 giai đoạn", invalidated_reason: null, due_at: null, version: 2 }
  ];
  const approval_decisions: Row[] = [
    { id: "apd_q109v1", tenant_id: T, request_id: APR.q109v1, decision: "approved", reason: "Đồng ý do dự án tham chiếu; giữ điều khoản thanh toán 2 giai đoạn", entity_version: 1, content_hash: v109.content_hash, decided_by: M("trung"), decided_at: vn("2026-11-10", "09:00"), outcome: "accepted" }
  ];
  return { quotes, quote_versions, quote_lines, approval_requests, approval_decisions };
}

// ---------------- Quyền liên hệ, chiến dịch, kết nối, ngân sách AI ----------------

export function settingsTables(): Record<string, Row[]> {
  const c = (id: string, customer: string, contact: string | null, channel: string, purpose: string, status: string, at: string, revoked?: string, source = "Form đăng ký (văn bản đồng ý v2)") => ({ id, tenant_id: T, customer_id: customer, contact_id: contact, lead_id: null, channel, purpose, status, source, text_version: "consent-v2", recorded_at: at, recorded_by: null, revoked_at: revoked ?? null, superseded_at: null, note: null });
  const consents: Row[] = [
    c("cst_an_email_care", CUS.minhAn, CON.an, "email", "care", "granted", vn("2026-11-16", "09:12")),
    c("cst_an_phone_care", CUS.minhAn, CON.an, "phone", "care", "granted", vn("2026-11-16", "09:12")),
    c("cst_an_email_mkt", CUS.minhAn, CON.an, "email", "marketing", "unknown", vn("2026-11-16", "09:12")),
    c("cst_trang_email_care", CUS.minhAn, CON.trang, "email", "care", "granted", vn("2026-11-18", "10:00"), undefined, "Xác nhận qua email với sales"),
    c("cst_trang_zalo_care", CUS.minhAn, CON.trang, "zalo", "care", "granted", vn("2026-11-18", "10:00"), undefined, "Xác nhận qua email với sales"),
    c("cst_yen_email_mkt", CUS.hoangYen, CON.hoangYen, "email", "marketing", "granted", vn("2026-10-27", "20:30")),
    c("cst_yen_email_tx", CUS.hoangYen, CON.hoangYen, "email", "transactional", "granted", vn("2026-10-27", "20:30")),
    c("cst_chau_email_mkt", CUS.minhChau, CON.minhChau, "email", "marketing", "withdrawn", vn("2025-11-20"), vn("2026-11-01", "08:00")),
    c("cst_chau_email_tx", CUS.minhChau, CON.minhChau, "email", "transactional", "granted", vn("2025-11-20")),
    c("cst_chau_phone_care", CUS.minhChau, CON.minhChau, "phone", "care", "granted", vn("2025-11-20")),
    c("cst_bao_email_care", CUS.quocBao, CON.quocBao, "email", "care", "granted", vn("2026-11-10", "17:00")),
    c("cst_huong_zalo_care", CUS.maiHuong, CON.maiHuong, "zalo", "care", "granted", vn("2026-11-18", "13:30"))
  ];
  const suppressions: Row[] = [{ id: "sup_chau_mkt", tenant_id: T, customer_id: CUS.minhChau, contact_id: CON.minhChau, lead_id: null, channel: null, purpose: "marketing", reason: "Khách từ chối nhận tin tiếp thị qua email (01/11/2026)", created_by: M("thao"), created_at: vn("2026-11-01", "08:00"), lifted_at: null, lifted_by: null }];
  const campaigns: Row[] = [
    { id: CMP.aiB2b, tenant_id: T, code: "ADS-GG-Q4", name: "Coaching AI doanh nghiệp Q4 (Google)", channel: "google_ads", source_system: "ads", external_campaign_id: "gg-mock-001", utm_campaign: "coaching-ai-q4", started_on: "2026-09-01", ended_on: null, created_at: vn("2026-09-01") },
    { id: CMP.fbCourse, tenant_id: T, code: "ADS-FB-T11", name: "Khoá AI chủ doanh nghiệp T10-T11 (Facebook)", channel: "facebook_ads", source_system: "ads", external_campaign_id: "fb-mock-002", utm_campaign: "khoa-ai-t11", started_on: "2026-10-15", ended_on: null, created_at: vn("2026-10-15") },
    { id: CMP.event, tenant_id: T, code: "EV-2111", name: "Hội thảo AI cho doanh nghiệp 21/11", channel: "event", source_system: "event", external_campaign_id: null, utm_campaign: null, started_on: "2026-11-21", ended_on: "2026-11-21", created_at: vn("2026-11-01") },
    { id: CMP.seo, tenant_id: T, code: "SEO", name: "Tìm kiếm tự nhiên (SEO)", channel: "seo", source_system: "seo", external_campaign_id: null, utm_campaign: null, started_on: "2026-01-01", ended_on: null, created_at: vn("2026-01-01") }
  ];
  const at = vn("2026-11-01");
  const i = (id: string, key: string, name: string, category: string, status: string, caps: Record<string, unknown>, extra: Partial<Row> = {}) => ({ id, tenant_id: T, key, name, category, status, capabilities: caps, secret_ref: status === "connected" ? `secret://demo/${key}` : null, last_sync_at: status === "connected" ? vn("2026-11-23", "09:00") : null, last_error: null, last_error_at: null, affected_records: 0, owner_member_id: M("huy"), note: null, updated_at: at, version: 1, ...extra });
  const integrations: Row[] = [
    i(INT.workspace, "workspace", "TAKI Workspace (lịch, giao việc, thẻ CRM)", "workspace", "not_connected", { calendar: false, cards: false }, { note: "Chưa có hợp đồng API đã xác minh; lịch hẹn lưu trong CRM và đánh dấu Chưa đồng bộ" }),
    i(INT.ads, "ads", "Ads (chi phí, chiến dịch) - kết nối mô phỏng", "ads", "connected", { cost_sync: true, touchpoints: true }, { note: "Kết nối mô phỏng cho demo; dữ liệu chi phí là giả lập" }),
    i(INT.finance, "finance", "Tài chính (đối soát thu/hoàn) - kết nối mô phỏng", "finance", "connected", { payment_events: true, webhook: true }, { note: "Nhận sự kiện thanh toán có chữ ký; CRM chỉ đọc" }),
    i(INT.orders, "orders", "Hệ thống đơn hàng - kết nối mô phỏng", "orders", "connected", { create_order: true, lookup_by_business_key: true }),
    i(INT.lms, "lms", "Đào tạo (LMS) - ghi danh", "lms", "evaluating", { enrollment_request: false }, { note: "Đang khảo sát API ghi danh; yêu cầu ghi danh tạo ở trạng thái chờ" }),
    i(INT.email, "email_sandbox", "Email (sandbox mô phỏng nhà cung cấp)", "messaging", "connected", { send: true, delivery_receipts: true, read_receipts: false }, { note: "Sandbox: không gửi ra ngoài; nhà cung cấp mô phỏng trả trạng thái" }),
    i(INT.zalo, "zalo_oa", "Zalo OA", "messaging", "not_connected", { send: false }, { note: "Chưa xác minh quyền, quota và điều kiện gửi của nhà cung cấp" }),
    i(INT.hr, "hr", "Nhân sự (danh tính, nghỉ phép) - kết nối mô phỏng", "hr", "connected", { leaves: true, employees: true }),
    i(INT.website, "website_form", "Form website - kết nối mô phỏng", "website", "connected", { lead_capture: true, webhook: true })
  ];
  const ai_budgets: Row[] = [{ tenant_id: T, month: "2026-11", limit_vnd: "2000000", spent_vnd: "0", updated_at: vn("2026-11-01") }];
  return { consents, suppressions, campaigns, integrations, ai_budgets };
}

export const DEMO_LOGINS = [
  { email: "minhanh@taki.demo", name: "Nguyễn Minh Anh", role: "Sales doanh nghiệp", note: "Nhân vật chính: OPP-102 Công ty Minh An, 3 lead chờ nhận" },
  { email: "hung@taki.demo", name: "Lê Đức Hùng", role: "Trưởng nhóm sales doanh nghiệp", note: "Duyệt Q-102 v3 giảm 10%, phân công lead đội B2B" },
  { email: "trung@taki.demo", name: "Phạm Đức Trung", role: "Giám đốc kinh doanh", note: "Có MFA; cấu hình pipeline, quy tắc chia lead, dự báo" },
  { email: "thao@taki.demo", name: "Ngô Phương Thảo", role: "Sales khoá học", note: "Lead B2C, chăm sóc khách cá nhân" },
  { email: "hoa@taki.demo", name: "Đỗ Thanh Hoa", role: "Trưởng nhóm sales khoá học", note: "Người trực hàng chờ lead B2C" },
  { email: "nam@taki.demo", name: "Nguyễn Hoàng Nam", role: "Marketing", note: "Chỉ xem nguồn lead và kết quả tổng hợp" },
  { email: "my@taki.demo", name: "Lê Trà My", role: "Chăm sóc khách hàng", note: "Chỉ xem hồ sơ đã được bàn giao" },
  { email: "linh@taki.demo", name: "Hoàng Khánh Linh", role: "Tài chính", note: "Đọc thanh toán để đối soát; không sửa tiền trong CRM" },
  { email: "huy@taki.demo", name: "Nguyễn Quang Huy", role: "Quản trị kỹ thuật", note: "Có MFA; quản lý kết nối, không đọc nội dung khách" },
  { email: "quang@group.demo", name: "Lê Văn Quang", role: "Chủ sở hữu hai doanh nghiệp", note: "Chọn doanh nghiệp khi đăng nhập; số liệu không hợp nhất" }
];
