/**
 * Bộ DEMO-A tại 24/11/2026 (demo_fixture.json, đặc tả mục 12, 20). 4 đối tác active, 10 đơn mẫu, POL-01 v1 10% (VÍ DỤ, chưa phải chính sách TAKI).
 * Sổ hoa hồng được dựng bằng CHÍNH hàm lõi (commissionTarget, decideAttribution) để luôn khớp công thức:
 *   Earn 2.500.000 · Reverse 300.000 · ròng 2.200.000 = Holding 600.000 + Available 800.000 + Reserved 0 + Paid 800.000.
 * PB-001 là batch nháp gross 800.000, net chưa xác định, chưa reserve. O-008 (rủi ro) và O-010 (tranh chấp) KHÔNG có Earn.
 * PAY-001 là bản ghi lịch sử mẫu gross = net = 800.000, khấu trừ/phí 0; KHÔNG đặt khấu trừ mặc định cho batch mới.
 */
import { commissionTarget, decideAttribution, fold, type AttributionPolicy, type EvidenceCandidate } from "@taki/domain";
import { AGR1_V1, BETA, CP1, LDG1, LINE, M, MB, ORDER, P, PCODE, PERIOD_NOV, PERIOD_OCT, PM, POL1_V1, PRG1, PRG2, T } from "./ids";
import { sha, shortHash, vn, type Row } from "./util";

export const POL1_RULE = {
  commission_type: "percentage",
  rate_bps: 1000,
  base: "collected_eligible_line_value",
  rounding: "half_up_cumulative",
  snapshot_at: "order_confirmed_at",
  exclude: ["tax", "shipping", "ineligible_lines"],
  attribution_priority: ["accepted_protected_lead", "valid_coupon", "last_eligible_click"],
  lead_protection_days: 14,
  click_window_days: 30,
  max_recipients_per_line: 1,
  tier_policy: "previous_period_for_next_period",
  hold_days: null,
  cap_per_order_minor: null,
  maturity_requires: ["confirmed_receipt_allocation", "service_eligibility", "configured_hold_elapsed", "no_blocking_case"],
  tax_configuration: null,
  payout_minimum: null,
  note: "Tất cả giá trị là ví dụ thiết kế; chưa phải chính sách TAKI chính thức."
} as const;

export const POLICY: AttributionPolicy = { priority: [...POL1_RULE.attribution_priority], lead_protection_days: 14, click_window_days: 30, max_recipients_per_line: 1 };

/** Kỳ vọng nghiệm thu AC40 (demo_fixture.json → expected). */
export const DEMO_A_EXPECTED = {
  gross_earned: 2_500_000,
  reversed: 300_000,
  net_earned: 2_200_000,
  holding: 600_000,
  available: 800_000,
  reserved: 0,
  paid: 800_000,
  commissionable_collected: 25_000_000,
  commissionable_refunded: 3_000_000
} as const;

const CREATED = "2026-09-15T02:00:00.000Z";

interface OrderSpec {
  n: number;
  partner: number | null;
  E: number;
  C: number;
  R: number;
  product: string;
  customer: string;
  confirmed: string;
  status: "confirmed" | "cancelled";
  attribution: "locked" | "none" | "pending_review" | "risk_review";
  service_eligible: boolean;
  hold_until: string | null;
  maturity_note: string | null;
  receipt_at: string | null;
  refund_at?: string | null;
}

/** 10 đơn DEMO-A (đúng E, C, R của demo_fixture.json). */
export const ORDERS: OrderSpec[] = [
  { n: 1, partner: 1, E: 10_000_000, C: 10_000_000, R: 0, product: "SP-01", customer: "KH-***01", confirmed: vn("2026-11-05", "10:00"), status: "confirmed", attribution: "locked", service_eligible: true, hold_until: vn("2026-11-10", "00:00"), maturity_note: "Dịch vụ đã bàn giao, hết thời gian giữ mẫu", receipt_at: vn("2026-11-06", "09:00") },
  { n: 2, partner: 1, E: 6_000_000, C: 3_000_000, R: 0, product: "SP-01", customer: "KH-***02", confirmed: vn("2026-11-12", "14:00"), status: "confirmed", attribution: "locked", service_eligible: false, hold_until: null, maturity_note: "Thu một phần; chờ hoàn tất dịch vụ và cấu hình thời gian giữ", receipt_at: vn("2026-11-13", "10:00") },
  { n: 3, partner: 2, E: 4_000_000, C: 4_000_000, R: 0, product: "SP-01", customer: "KH-***03", confirmed: vn("2026-11-06", "15:00"), status: "confirmed", attribution: "locked", service_eligible: true, hold_until: vn("2026-11-12", "00:00"), maturity_note: "Dịch vụ đã bàn giao", receipt_at: vn("2026-11-07", "09:30") },
  { n: 4, partner: 2, E: 5_000_000, C: 5_000_000, R: 3_000_000, product: "SP-01", customer: "KH-***04", confirmed: vn("2026-11-07", "11:00"), status: "confirmed", attribution: "locked", service_eligible: true, hold_until: vn("2026-11-13", "00:00"), maturity_note: "Dịch vụ đã bàn giao; hoàn một phần REF-004", receipt_at: vn("2026-11-08", "10:00"), refund_at: vn("2026-11-20", "15:00") },
  { n: 5, partner: 3, E: 3_000_000, C: 3_000_000, R: 0, product: "SP-01", customer: "KH-***05", confirmed: vn("2026-11-14", "16:00"), status: "confirmed", attribution: "locked", service_eligible: false, hold_until: null, maturity_note: "Chờ hoàn tất dịch vụ; thời gian giữ chưa cấu hình", receipt_at: vn("2026-11-15", "09:00") },
  { n: 6, partner: 3, E: 2_000_000, C: 0, R: 0, product: "SP-01", customer: "KH-***06", confirmed: vn("2026-11-18", "10:00"), status: "confirmed", attribution: "locked", service_eligible: false, hold_until: null, maturity_note: "Chưa thu tiền", receipt_at: null },
  { n: 7, partner: null, E: 2_000_000, C: 2_000_000, R: 0, product: "SP-01", customer: "KH-***07", confirmed: vn("2026-11-16", "09:00"), status: "confirmed", attribution: "none", service_eligible: true, hold_until: null, maturity_note: "Không có bằng chứng attribution đủ điều kiện", receipt_at: vn("2026-11-17", "09:00") },
  { n: 8, partner: 4, E: 1_000_000, C: 1_000_000, R: 0, product: "SP-01", customer: "KH-***08", confirmed: vn("2026-11-15", "11:00"), status: "confirmed", attribution: "risk_review", service_eligible: false, hold_until: null, maturity_note: "Đang kiểm tra rủi ro RISK-008", receipt_at: vn("2026-11-16", "10:00") },
  { n: 9, partner: 1, E: 2_000_000, C: 0, R: 0, product: "SP-01", customer: "KH-***09", confirmed: vn("2026-11-17", "15:00"), status: "cancelled", attribution: "locked", service_eligible: false, hold_until: null, maturity_note: "Đơn huỷ, chưa thu", receipt_at: null },
  { n: 10, partner: null, E: 1_500_000, C: 1_500_000, R: 0, product: "SP-01", customer: "KH-***10", confirmed: vn("2026-11-18", "16:00"), status: "confirmed", attribution: "pending_review", service_eligible: false, hold_until: null, maturity_note: "Hai nguồn tranh chấp attribution (LD-010)", receipt_at: vn("2026-11-19", "09:00") }
];

const p3 = (n: number) => String(n).padStart(3, "0");
const LANDING_HOST = "learn.example.test";

export function demoTables(): Record<string, Row[]> {
  const programs: Row[] = [
    { id: PRG1, tenant_id: T, code: "PRG-01", name: "Đào tạo AI", products: ["SP-01"], audience: ["company", "collaborator", "affiliate"], regions: "Toàn quốc", currency: "VND", starts_on: "2026-10-01", ends_on: null, state: "active", owner_member_id: M("lananh"), landing_hosts: [LANDING_HOST], restricted_channels: ["Quảng cáo dùng tên thương hiệu", "Tin nhắn hàng loạt không có quyền liên hệ"], new_customer_rule: "Khách chưa có đơn SP-01 trong 12 tháng (ví dụ, chờ duyệt)", repurchase_rule: null, payout_condition: "Chưa cấu hình: khấu trừ, chứng từ và ngưỡng chi chờ bộ phận phụ trách xác nhận", note: "Demo hoạt động. Tỷ lệ và thời hạn là ví dụ cần phê duyệt.", created_at: CREATED, updated_at: CREATED, version: 1 },
    { id: PRG2, tenant_id: T, code: "PRG-02", name: "Coaching", products: [], audience: ["company"], regions: "Toàn quốc", currency: "VND", starts_on: null, ends_on: null, state: "draft", owner_member_id: M("lananh"), landing_hosts: [], restricted_channels: [], new_customer_rule: null, repurchase_rule: null, payout_condition: null, note: "Chờ cấu hình điều kiện tham gia, công thức, ghi nhận và người duyệt", created_at: vn("2026-11-20", "10:00"), updated_at: vn("2026-11-20", "10:00"), version: 1 }
  ];
  const policy_versions: Row[] = [
    { id: POL1_V1, tenant_id: T, policy_code: "POL-01", version: 1, program_id: PRG1, scope_key: "PRG-01:all", title: "POL-01 v1 · Công thức mẫu", state: "active", rule_json: POL1_RULE, content_hash: sha(POL1_RULE), effective_from: vn("2026-10-01", "00:00"), effective_to: null, demo_only: true, proposed_by: M("lananh"), approved_by: M("trung"), approved_at: vn("2026-09-28", "15:00"), change_note: "Bản mô phỏng ban đầu (demo_only)", created_at: CREATED, updated_at: CREATED, row_version: 1 }
  ];
  const tier_rules: Row[] = ["BRONZE", "SILVER", "GOLD"].map((tier, i) => ({ id: `tier_${tier.toLowerCase()}`, tenant_id: T, program_id: PRG1, tier, rank: i + 1, min_basis_minor: null, rate_bps: null, bonus_rule_id: null, bonus_minor: null, bonus_cap_minor: null, note: ["Thành viên mới", "Đạt điều kiện kỳ trước", "Đạt điều kiện chất lượng"][i], demo_only: true }));
  const AGR_BODY = [
    "1. Sản phẩm và kênh\nGiới thiệu sản phẩm thuộc PRG-01 qua kênh được cho phép.",
    "2. Ghi nhận và hoa hồng\nTheo POL-01 v1, nguồn giới thiệu và tiền thu đã xác minh.",
    "3. Đối soát và hoàn tiền\nBảng kê có dòng chi tiết; điều chỉnh luôn giữ nguồn gốc.",
    "4. Điều kiện chi trả\nHồ sơ nhận tiền và các khoản khấu trừ cần được xác nhận."
  ].join("\n\n");
  const agreements: Row[] = [
    { id: AGR1_V1, tenant_id: T, code: "AGR-001", version: 1, program_id: PRG1, title: "AGR-001 · Điều khoản chương trình", body: AGR_BODY, content_hash: sha(AGR_BODY), material_change: false, state: "active", effective_from: vn("2026-10-01", "00:00"), source_ref: "App 05 · tài liệu ký (chưa kết nối thật)", created_at: CREATED }
  ];

  const partnerSpec = [
    { n: 1, name: "Minh An", kind: "collaborator", legal: null, contact: "091••••201", channels: ["Kênh nội dung cá nhân"], created: vn("2026-10-02", "09:00") },
    { n: 2, name: "An Phát", kind: "company", legal: "Công ty TNHH An Phát (mô phỏng)", contact: "a•••@anphat.demo", channels: ["Website doanh nghiệp", "Hội thảo khách hàng"], created: vn("2026-10-03", "09:00") },
    { n: 3, name: "Thu Hà", kind: "affiliate", legal: null, contact: "098••••303", channels: ["Blog cá nhân"], created: vn("2026-10-05", "09:00") },
    { n: 4, name: "Hoàng Nam", kind: "affiliate", legal: null, contact: "097••••404", channels: ["Mạng xã hội"], created: vn("2026-10-08", "09:00") }
  ];
  const partners: Row[] = partnerSpec.map((p) => ({ id: P(p.n), tenant_id: T, code: PCODE(p.n), name: p.name, kind: p.kind, legal_name: p.legal, owner_member_id: M("lananh"), status: "active", identity_ref: `PEOPLE-PARTNER-${p3(p.n)}`, contact_masked: p.contact, channels: p.channels, display_consent: p.n !== 4, application_id: null, search_text: fold(`${PCODE(p.n)} ${p.name} ${p.legal ?? ""}`), created_at: p.created, updated_at: p.created, version: 1 }));
  const partner_memberships: Row[] = partnerSpec.map((p) => ({ id: MB(p.n), tenant_id: T, code: `MB-${p3(p.n)}`, partner_id: P(p.n), program_id: PRG1, state: "active", agreement_code: "AGR-001", agreement_version_required: 1, agreement_version_accepted: 1, valid_from: "2026-10-01", valid_to: null, tier: "BRONZE", owner_member_id: M("lananh"), state_reason: "Kích hoạt sau khi chấp thuận AGR-001 v1 (mô phỏng)", created_at: p.created, updated_at: p.created, version: 1 }));
  const membership_events: Row[] = partnerSpec.map((p) => ({ id: `mbe_${p3(p.n)}_1`, tenant_id: T, membership_id: MB(p.n), from_state: "pending", to_state: "active", reason: "Đủ điều kiện: hồ sơ duyệt, chấp thuận AGR-001 v1", actor_id: M("lananh"), occurred_at: p.created }));
  const agreement_acceptances: Row[] = partnerSpec.map((p) => ({ id: `acc_${p3(p.n)}`, tenant_id: T, agreement_id: AGR1_V1, agreement_code: "AGR-001", agreement_version: 1, content_hash: sha(AGR_BODY), partner_id: P(p.n), membership_id: MB(p.n), actor_id: PM(p.n), evidence_ref: `EVD-ACC-${PCODE(p.n)} (mô phỏng, chưa kết nối chữ ký thật)`, accepted_at: p.created }));

  // Hồ sơ AP-001: revision 2, cần bổ sung (M04)
  const ap1r1 = { kind: "individual", partner_type: "collaborator", applicant_name: "Ứng viên mẫu", channel: "Kênh đào tạo mẫu", program: "PRG-01", purpose: "Giới thiệu khoá đào tạo AI cho cộng đồng học viên", consent: true };
  const ap1r2 = { ...ap1r1, purpose: "Giới thiệu khoá đào tạo AI cho cộng đồng học viên; bổ sung đường dẫn kênh", channels: ["Kênh đào tạo mẫu"] };
  const partner_applications: Row[] = [
    { id: "app_001", tenant_id: T, code: "AP-001", kind: "individual", partner_type: "collaborator", applicant_name: "Ứng viên mẫu", contact_ref: "CRM-CONTACT-AP001", contact_masked: "090••••111", channel: "Kênh đào tạo mẫu", channels: ["Kênh đào tạo mẫu"], purpose: ap1r2.purpose, program_id: PRG1, consent_ref: "CONSENT-AP001 (mô phỏng)", consent_at: vn("2026-11-18", "09:00"), state: "needs_info", revision: 2, sensitive: false, source: "public", author_member_id: null, reviewer_member_id: M("lananh"), decision: "request_info", decision_reason: "Cần xác minh quyền quản lý kênh và bằng chứng chấp thuận điều khoản", decided_at: vn("2026-11-21", "10:00"), duplicate_signals: [{ signal: "Kết quả kiểm tra trùng", detail: "Chưa có kết luận", source: "CRM (mô phỏng)" }], info_request: "Bổ sung bằng chứng quản lý kênh", partner_id: null, created_at: vn("2026-11-18", "09:00"), updated_at: vn("2026-11-22", "08:30"), version: 3 }
  ];
  const application_revisions: Row[] = [
    { id: "apr_001_1", tenant_id: T, application_id: "app_001", revision: 1, snapshot: ap1r1, content_hash: sha(ap1r1), actor_id: "public:AP-001", created_at: vn("2026-11-18", "09:00") },
    { id: "apr_001_2", tenant_id: T, application_id: "app_001", revision: 2, snapshot: ap1r2, content_hash: sha(ap1r2), actor_id: "public:AP-001", created_at: vn("2026-11-22", "08:30") }
  ];

  const landings: Row[] = [
    { id: LDG1, tenant_id: T, code: "LDG-01", program_id: PRG1, title: "Landing mẫu Đào tạo AI", url: `https://${LANDING_HOST}/ai`, host: LANDING_HOST, allowed: true, state: "active" }
  ];
  const campaigns: Row[] = [
    { id: CP1, tenant_id: T, code: "CP-001", program_id: PRG1, name: "Chiến dịch đào tạo AI", landing_id: LDG1, products: ["SP-01"], audience: "Đối tác đã được tham gia PRG-01", starts_on: null, ends_on: null, state: "active", owner_member_id: M("lananh"), created_at: CREATED, version: 1 }
  ];
  const asset = (n: number, kind: string, title: string, desc: string): Row => ({ id: `ast_${p3(n)}`, tenant_id: T, code: `AS-${p3(n)}`, campaign_id: CP1, program_id: PRG1, kind, title, content_version: 1, source_ref: `App 06 · bản thiết kế mẫu (KB-PRG01-${p3(n)})`, body: desc, state: "active", expires_on: "2027-03-31", revoked_at: null, revoke_reason: null, created_at: CREATED, version: 1 });
  const assets: Row[] = [
    asset(1, "post", "Bài giới thiệu", "Thông điệp chương trình"),
    asset(2, "faq", "FAQ bán hàng", "Câu hỏi và điều kiện"),
    asset(3, "video", "Video giới thiệu", "Kịch bản mẫu cho đối tác"),
    asset(4, "image", "Ảnh chiến dịch", "Bố cục và nhận diện")
  ];
  const referral_links: Row[] = [
    { id: "lnk_001", tenant_id: T, code: "LNK-001", token: "demo-p001", partner_id: P(1), membership_id: MB(1), landing_id: LDG1, campaign_id: CP1, url: "https://go.example.test/r/demo-p001", utm: { utm_source: "partner", utm_medium: "referral", utm_campaign: "CP-001" }, channel_label: "Kênh nội dung cá nhân", expires_at: vn("2027-01-31", "23:59"), state: "active", simulated: true, created_by: M("lananh"), created_at: vn("2026-10-02", "10:00") },
    { id: "lnk_003", tenant_id: T, code: "LNK-003", token: "demo-p003", partner_id: P(3), membership_id: MB(3), landing_id: LDG1, campaign_id: CP1, url: "https://go.example.test/r/demo-p003", utm: { utm_source: "partner", utm_medium: "referral", utm_campaign: "CP-001" }, channel_label: "Blog cá nhân", expires_at: vn("2027-01-31", "23:59"), state: "active", simulated: true, created_by: PM(3), created_at: vn("2026-10-05", "10:00") }
  ];
  const coupon = (n: number, code: string): Row => ({ id: `cpn_${p3(n)}`, tenant_id: T, code, partner_id: P(n), membership_id: MB(n), program_id: PRG1, discount_label: "Chờ App 05 xác nhận", products: ["SP-01"], valid_from: vn("2026-10-01", "00:00"), valid_to: vn("2026-12-31", "23:59"), usage_limit: 50, used_count: n === 2 ? 2 : 0, stacking_rule: "Không cộng dồn với khuyến mại khác (bản mẫu)", conditions: "Giá và giảm giá do App 05 xác nhận; coupon không tự bảo đảm hoa hồng", state: "active", created_by: M("lananh"), created_at: vn("2026-10-02", "10:00"), version: 1 });
  const coupons: Row[] = [coupon(1, "MA-DEMO"), coupon(2, "AP-DEMO"), coupon(3, "HA-DEMO")];

  // Khách CRM (chỉ máy chủ dùng để tra trùng, không trả về cổng đối tác)
  const crm_customers: Row[] = [
    ...ORDERS.map((o) => ({ id: `crm_cus_${p3(o.n)}`, tenant_id: T, customer_ref: `CRM-CUS-${p3(o.n)}`, phone_hash: sha(`09000000${String(o.n).padStart(2, "0")}`), email_hash: null, display_masked: o.customer, sales_owner_member_id: M("minhanh"), existing_customer: true })),
    { id: "crm_cus_090", tenant_id: T, customer_ref: "CRM-CUS-090", phone_hash: sha("0900000090"), email_hash: sha("khachcu@example.test"), display_masked: "KH-***90", sales_owner_member_id: M("minhanh"), existing_customer: true }
  ];

  // Lead đối tác (RF-xxx): O-001, O-002, O-008, O-009 qua lead; O-010 hai lead cùng mức ưu tiên
  const lead = (code: string, n: number, partner: number, occurred: string, extra: Partial<Row> = {}): Row => ({ id: `ref_${code.slice(3).toLowerCase()}`, tenant_id: T, code, partner_id: P(partner), membership_id: MB(partner), customer_ref: `CRM-CUS-${p3(n)}`, customer_code: ORDERS[n - 1].customer, contact_masked: `090••••0${String(n).padStart(2, "0")}`, organization: null, need: "Đào tạo AI doanh nghiệp", channel: "Trao đổi trực tiếp", consent_ref: `CONSENT-${code} (mô phỏng)`, evidence_ref: `EVD-${code}`, state: "accepted", public_result: "receivable", crm_lead_ref: `CRM-LEAD-${code}`, sales_owner_member_id: M("minhanh"), duplicate_of: null, protected_until: new Date(Date.parse(occurred) + 14 * 86_400_000).toISOString(), occurred_at: occurred, received_at: occurred, decided_by: "system:crm", decided_at: occurred, version: 1, ...extra });
  const referrals: Row[] = [
    lead("RF-001", 1, 1, vn("2026-11-01", "09:00")),
    lead("RF-002", 2, 1, vn("2026-11-08", "09:00")),
    lead("RF-008", 8, 4, vn("2026-11-12", "10:00")),
    lead("RF-009", 9, 1, vn("2026-11-13", "10:00")),
    lead("RF-010", 10, 4, vn("2026-11-14", "09:00")),
    lead("RF-011", 10, 3, vn("2026-11-14", "09:00"))
  ];
  const lead_cases: Row[] = [
    { id: "lc_010", tenant_id: T, code: "LD-010", referral_ids: ["ref_010", "ref_011"], order_line_id: LINE(10), signal: "Hai nguồn đề nghị cùng thời điểm, mức ưu tiên tương đương", protection_note: "Cả hai lead còn trong cửa sổ bảo vệ demo 14 ngày", state: "open", decision: null, decision_reason: null, reviewer_member_id: null, decided_at: null, created_at: vn("2026-11-18", "16:05"), version: 1 }
  ];
  const touchpoints: Row[] = [
    { id: "tp_003", tenant_id: T, kind: "coupon_applied", link_id: null, coupon_id: "cpn_002", partner_id: P(2), membership_id: MB(2), visitor_ref: null, customer_ref: "CRM-CUS-003", consent: true, valid: true, invalid_reason: null, utm: null, occurred_at: vn("2026-11-06", "14:50"), received_at: vn("2026-11-06", "14:50") },
    { id: "tp_004", tenant_id: T, kind: "coupon_applied", link_id: null, coupon_id: "cpn_002", partner_id: P(2), membership_id: MB(2), visitor_ref: null, customer_ref: "CRM-CUS-004", consent: true, valid: true, invalid_reason: null, utm: null, occurred_at: vn("2026-11-07", "10:40"), received_at: vn("2026-11-07", "10:40") },
    { id: "tp_005", tenant_id: T, kind: "click", link_id: "lnk_003", coupon_id: null, partner_id: P(3), membership_id: MB(3), visitor_ref: `vis_${shortHash("005")}`, customer_ref: "CRM-CUS-005", consent: true, valid: true, invalid_reason: null, utm: { utm_campaign: "CP-001" }, occurred_at: vn("2026-11-10", "20:15"), received_at: vn("2026-11-10", "20:15") },
    { id: "tp_006", tenant_id: T, kind: "click", link_id: "lnk_003", coupon_id: null, partner_id: P(3), membership_id: MB(3), visitor_ref: `vis_${shortHash("006")}`, customer_ref: "CRM-CUS-006", consent: true, valid: true, invalid_reason: null, utm: { utm_campaign: "CP-001" }, occurred_at: vn("2026-11-15", "21:00"), received_at: vn("2026-11-15", "21:00") },
    { id: "tp_007", tenant_id: T, kind: "utm", link_id: null, coupon_id: null, partner_id: P(1), membership_id: MB(1), visitor_ref: null, customer_ref: "CRM-CUS-007", consent: false, valid: false, invalid_reason: "UTM chỉ phục vụ phân tích, không đủ làm bằng chứng", utm: { utm_source: "minhan" }, occurred_at: vn("2026-11-15", "08:00"), received_at: vn("2026-11-15", "08:00") }
  ];

  // ----- Đơn: snapshot dòng hàng + attribution tính bằng decideAttribution
  const evidenceFor = (n: number): EvidenceCandidate[] => {
    const cus = `CRM-CUS-${p3(n)}`;
    const ev: EvidenceCandidate[] = [];
    for (const r of referrals.filter((x) => x.customer_ref === cus)) ev.push({ id: String(r.code), kind: "lead", partner_id: String(r.partner_id), membership_id: String(r.membership_id), occurred_at: String(r.occurred_at), valid: true, protected_until: String(r.protected_until) });
    for (const t of touchpoints.filter((x) => x.customer_ref === cus)) {
      const kind = t.kind === "coupon_applied" ? "coupon" : t.kind === "click" ? "click" : "utm";
      const label = t.kind === "coupon_applied" ? coupons.find((c) => c.id === t.coupon_id)?.code : t.link_id ? referral_links.find((l) => l.id === t.link_id)?.code : "UTM";
      ev.push({ id: `${label}@${String(t.id)}`, kind: kind as EvidenceCandidate["kind"], partner_id: String(t.partner_id), membership_id: (t.membership_id as string) ?? null, occurred_at: String(t.occurred_at), valid: Boolean(t.valid), invalid_reason: (t.invalid_reason as string) ?? null });
    }
    return ev;
  };

  const order_lines: Row[] = [];
  const attribution_decisions: Row[] = [];
  for (const o of ORDERS) {
    const decided = decideAttribution(evidenceFor(o.n), o.confirmed, POLICY);
    const state = o.attribution === "risk_review" ? "risk_review" : decided.state;
    if (o.attribution !== "risk_review" && decided.state !== o.attribution) throw new Error(`DEMO-A: attribution ${ORDER(o.n)} tính ra ${decided.state} khác kỳ vọng ${o.attribution}`);
    if (o.partner && decided.winner && decided.winner.partner_id !== P(o.partner)) throw new Error(`DEMO-A: người hưởng ${ORDER(o.n)} lệch`);
    const decId = `atd_${p3(o.n)}_1`;
    attribution_decisions.push({ id: decId, tenant_id: T, order_line_id: LINE(o.n), revision: 1, state, rule: decided.rule, winner_partner_id: o.partner ? P(o.partner) : null, winner_membership_id: o.partner ? MB(o.partner) : null, winner_evidence_id: decided.winner?.evidence_id ?? null, policy_version_id: POL1_V1, evidence: decided.considered, reason_code: o.attribution === "risk_review" ? "risk_signal_hold" : decided.reason_code, reason: o.attribution === "risk_review" ? "Bằng chứng lead hợp lệ nhưng có tín hiệu rủi ro; tạm giữ, chưa ghi hoa hồng" : o.attribution === "pending_review" ? "Hai lead cùng mức ưu tiên của hai đối tác; chờ người xét độc lập" : null, decided_by: "system:attribution", decided_at: o.confirmed, supersedes_id: null });
    order_lines.push({ id: LINE(o.n), tenant_id: T, order_id: ORDER(o.n), line_no: 1, source_revision: 1, product_code: o.product, product_name: "Khoá Đào tạo AI (SP-01 · ví dụ)", customer_ref: `CRM-CUS-${p3(o.n)}`, customer_code: o.customer, eligible_value_minor: o.E, currency: "VND", order_status: o.status, confirmed_at: o.confirmed, policy_version_id: POL1_V1, rate_bps: 1000, attribution_state: state, attribution_decision_id: decId, partner_id: o.partner ? P(o.partner) : null, membership_id: o.partner ? MB(o.partner) : null, service_eligible: o.service_eligible, hold_until: o.hold_until, maturity_note: o.maturity_note, allocation_state: "allocated", last_receipt_version: o.C ? 2 : 0, source_version: o.R ? 3 : o.C ? 2 : 1, period_code: "2026-11", created_at: o.confirmed, updated_at: o.refund_at ?? o.receipt_at ?? o.confirmed, version: 1 });
  }
  // Đơn của doanh nghiệp Beta trùng mã O-001 (cách ly tenant AC01)
  order_lines.push({ id: "BETA-O-001-L1", tenant_id: BETA, order_id: "O-001", line_no: 1, source_revision: 1, product_code: "BETA-SP", product_name: "Sản phẩm Beta", customer_ref: "BETA-CUS-001", customer_code: "KH-***B1", eligible_value_minor: 7_000_000, currency: "VND", order_status: "confirmed", confirmed_at: vn("2026-11-10", "10:00"), policy_version_id: null, rate_bps: null, attribution_state: "none", attribution_decision_id: null, partner_id: null, membership_id: null, service_eligible: false, hold_until: null, maturity_note: null, allocation_state: "allocated", last_receipt_version: 0, source_version: 1, period_code: "2026-11", created_at: vn("2026-11-10", "10:00"), updated_at: vn("2026-11-10", "10:00"), version: 1 });

  const receipt_allocations: Row[] = ORDERS.filter((o) => o.C > 0).map((o) => ({ id: `rca_${p3(o.n)}`, tenant_id: T, payment_ref: `RCPT-${p3(o.n)}`, order_line_id: LINE(o.n), amount_minor: o.C, source_event_id: `evt_app05_rcpt_${p3(o.n)}`, source_version: 2, reconciled_at: o.receipt_at, received_at: o.receipt_at }));
  const refund_allocations: Row[] = ORDERS.filter((o) => o.R > 0).map((o) => ({ id: `rfa_${p3(o.n)}`, tenant_id: T, refund_ref: `REF-${p3(o.n)}`, order_line_id: LINE(o.n), amount_minor: o.R, source_event_id: `evt_app05_ref_${p3(o.n)}`, source_version: 3, confirmed_at: o.refund_at, received_at: o.refund_at }));
  const inbox = (eventId: string, type: string, o: OrderSpec, version: number, at: string, payload: Record<string, unknown>): Row => ({ id: `sei_${eventId}`, tenant_id: T, event_id: eventId, producer: "app05", event_type: type, aggregate_id: ORDER(o.n), aggregate_version: version, schema_version: "1", correlation_id: `corr_${eventId}`, occurred_at: at, received_at: at, payload, request_hash: sha(payload), status: "processed", result: { note: "Dữ liệu mô phỏng DEMO-A" }, error: null, processed_at: at, attempts: 1 });
  const source_event_inbox: Row[] = [
    ...ORDERS.map((o) => inbox(`evt_app05_ord_${p3(o.n)}`, "OrderConfirmed", o, 1, o.confirmed, { order_id: ORDER(o.n), lines: [{ line_id: LINE(o.n), eligible_value_minor: o.E, currency: "VND" }] })),
    ...ORDERS.filter((o) => o.C > 0).map((o) => inbox(`evt_app05_rcpt_${p3(o.n)}`, "ReceiptReconciled", o, 2, o.receipt_at!, { payment_ref: `RCPT-${p3(o.n)}`, allocations: [{ line_id: LINE(o.n), amount_minor: o.C }] })),
    ...ORDERS.filter((o) => o.R > 0).map((o) => inbox(`evt_app05_ref_${p3(o.n)}`, "RefundConfirmed", o, 3, o.refund_at!, { refund_ref: `REF-${p3(o.n)}`, allocations: [{ line_id: LINE(o.n), amount_minor: o.R }] }))
  ];

  // ----- Sổ hoa hồng: dựng bằng commissionTarget (đúng công thức), mã bút toán khớp M19
  const commission_entries: Row[] = [];
  const entry = (code: string, partner: number, line: string | null, type: string, amount: number | bigint, from: string | null, to: string | null, at: string, source_key: string, extra: Partial<Row> = {}) =>
    commission_entries.push({ id: `led_${code.toLowerCase().replace(/-/g, "_")}`, tenant_id: T, code, partner_id: P(partner), order_line_id: line, policy_version_id: line ? POL1_V1 : null, type, amount_minor: Number(amount), currency: "VND", from_bucket: from, to_bucket: to, source_key, source_ref: null, target_after_minor: null, period_code: "2026-11", period_of_origin: null, payout_line_id: null, adjustment_id: null, reason: null, actor_id: "system:engine", occurred_at: at, created_at: at, ...extra });
  const earnable = ORDERS.filter((o) => o.attribution === "locked" && o.partner && o.C > 0 && o.status === "confirmed");
  for (const o of earnable) {
    const gross = commissionTarget({ eligible: o.E, collected: o.C, refunded: 0, rateBps: 1000 }).target;
    entry(`LED-E${String(o.n).padStart(2, "0")}`, o.partner!, LINE(o.n), "Earn", gross, null, "Holding", o.receipt_at!, `earn:evt_app05_rcpt_${p3(o.n)}:${LINE(o.n)}`, { source_ref: `RCPT-${p3(o.n)}`, target_after_minor: Number(gross) });
    if (o.service_eligible && o.hold_until) entry(`LED-L${String(o.n).padStart(2, "0")}`, o.partner!, LINE(o.n), "Release", gross, "Holding", "Available", o.hold_until, `release:${LINE(o.n)}:1`, { reason: o.maturity_note });
    if (o.R > 0) {
      const net = commissionTarget({ eligible: o.E, collected: o.C, refunded: o.R, rateBps: 1000 }).target;
      entry(`LED-R${String(o.n).padStart(2, "0")}`, o.partner!, LINE(o.n), "Reverse", gross - net, "Available", null, o.refund_at!, `reverse:evt_app05_ref_${p3(o.n)}:${LINE(o.n)}:Available`, { source_ref: `REF-${p3(o.n)}`, target_after_minor: Number(net) });
    }
  }
  // Lịch sử chi P-001 (PB-000 → PAY-001): Reserve rồi Settle 800.000 trên O-001
  entry("LED-V01", 1, LINE(1), "Reserve", 800_000, "Available", "Reserved", vn("2026-11-14", "10:00"), "reserve:pbl_000_1:O-001-L1", { payout_line_id: "pbl_000_1", reason: "PB-000 (lịch sử mẫu)" });
  entry("LED-S01", 1, LINE(1), "Settle", 800_000, "Reserved", "Paid", vn("2026-11-18", "16:00"), "settle:pbl_000_1:O-001-L1", { payout_line_id: "pbl_000_1", source_ref: "PAY-001", reason: "Kết quả thanh toán mẫu đã xác minh (demo_confirmed)" });
  commission_entries.sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)));

  const periods: Row[] = [
    { id: PERIOD_OCT, tenant_id: T, code: "2026-10", starts_on: "2026-10-01", ends_on: "2026-10-31", timezone: "Asia/Ho_Chi_Minh", cut_off: vn("2026-10-31", "23:59"), state: "finalized", finalized_at: vn("2026-11-03", "17:00"), finalized_by: M("mai"), version: 2 },
    { id: PERIOD_NOV, tenant_id: T, code: "2026-11", starts_on: "2026-11-01", ends_on: "2026-11-30", timezone: "Asia/Ho_Chi_Minh", cut_off: vn("2026-11-30", "23:59"), state: "open", finalized_at: null, finalized_by: null, version: 1 },
    { id: "per_beta_2026_11", tenant_id: BETA, code: "2026-11", starts_on: "2026-11-01", ends_on: "2026-11-30", timezone: "Asia/Ho_Chi_Minh", cut_off: vn("2026-11-30", "23:59"), state: "open", finalized_at: null, finalized_by: null, version: 1 }
  ];

  // ----- Bảng kê nháp ST-001 (P-001), ST-002 (P-002) kỳ 11/2026, đầu kỳ demo 0
  const stmt = (code: string, partner: number): Row => {
    const own = commission_entries.filter((e) => e.partner_id === P(partner));
    const sum = (t: string) => own.filter((e) => e.type === t).reduce((s, e) => s + Number(e.amount_minor), 0);
    const bucket = (b: string) => own.reduce((s, e) => s + (e.to_bucket === b ? Number(e.amount_minor) : 0) - (e.from_bucket === b ? Number(e.amount_minor) : 0), 0);
    const snapshot = { partner: PCODE(partner), period: "2026-11", opening_minor: 0, entries: own.map((e) => ({ code: e.code, type: e.type, amount_minor: e.amount_minor, line: e.order_line_id })), policy: "POL-01/v1" };
    return { id: `stm_${code.slice(3)}`, tenant_id: T, code, partner_id: P(partner), period_code: "2026-11", revision: 1, state: "draft", cut_off: vn("2026-11-30", "23:59"), opening_minor: 0, earned_minor: sum("Earn"), reversed_minor: sum("Reverse"), released_minor: sum("Release"), reserved_minor: sum("Reserve"), settled_minor: sum("Settle"), holding_minor: bucket("Holding"), available_minor: bucket("Available"), paid_minor: bucket("Paid"), recoverable_minor: 0, pending_items: [], ledger_refs: own.map((e) => String(e.code)), snapshot, content_hash: sha(snapshot), supersedes_id: null, prepared_by: M("mai"), issued_at: null, response: null, responded_at: null, finalized_at: null, created_at: vn("2026-11-23", "09:00"), version: 1 };
  };
  const statements: Row[] = [stmt("ST-001", 1), stmt("ST-002", 2)];

  // ----- Tài khoản nhận tiền (che), cấu hình chi chưa xác nhận, batch lịch sử PB-000 và nháp PB-001
  const payout_profiles: Row[] = [
    { id: "ppf_001_v1", tenant_id: T, partner_id: P(1), profile_version: 1, state: "pending_verification", bank_name: "Ngân hàng mô phỏng", account_holder: "Minh An", account_last4: "4821", account_cipher: "enc:demo:không-giải-mã-được", fingerprint: sha("demo-account-p001"), requested_by: PM(1), requested_at: vn("2026-10-02", "11:00"), step_up_at: null, cooldown_until: null, verified_by: null, verified_at: null, decision_reason: null, created_at: vn("2026-10-02", "11:00"), version: 1 },
    { id: "ppf_002_v1", tenant_id: T, partner_id: P(2), profile_version: 1, state: "pending_verification", bank_name: "Ngân hàng mô phỏng", account_holder: "Công ty TNHH An Phát (mô phỏng)", account_last4: "7310", account_cipher: "enc:demo:không-giải-mã-được", fingerprint: sha("demo-account-p002"), requested_by: PM(2), requested_at: vn("2026-10-03", "11:00"), step_up_at: null, cooldown_until: null, verified_by: null, verified_at: null, decision_reason: null, created_at: vn("2026-10-03", "11:00"), version: 1 }
  ];
  const payout_settings: Row[] = [
    { tenant_id: T, tax_configuration: null, deductions_confirmed: false, eligibility_confirmed: false, documents_rule: null, payout_minimum_minor: null, confirmed_by: null, confirmed_at: null, note: "Khấu trừ, chứng từ, phí và ngưỡng chi chưa được bộ phận phụ trách xác nhận. Không hardcode thuế.", version: 1 },
    { tenant_id: BETA, tax_configuration: null, deductions_confirmed: false, eligibility_confirmed: false, documents_rule: null, payout_minimum_minor: null, confirmed_by: null, confirmed_at: null, note: null, version: 1 }
  ];
  const pb0Lines = [{ partner: 1, gross: 800_000, items: [{ order_line_id: LINE(1), amount_minor: 800_000 }] }];
  const pb0Hash = sha({ lines: pb0Lines, gross: 800_000, deductions: 0, fees: 0, net: 800_000, currency: "VND" });
  const pb1Lines = [
    { partner: 1, gross: 200_000, profile_version: 1, items: [{ order_line_id: LINE(1), amount_minor: 200_000 }] },
    { partner: 2, gross: 600_000, profile_version: 1, items: [{ order_line_id: LINE(3), amount_minor: 400_000 }, { order_line_id: LINE(4), amount_minor: 200_000 }] }
  ];
  const pb1Hash = sha({ lines: pb1Lines, gross: 800_000, deductions: null, fees: null, net: null, currency: "VND" });
  const payout_batches: Row[] = [
    { id: "pb_000", tenant_id: T, code: "PB-000", state: "closed", period_code: "2026-11", currency: "VND", gross_minor: 800_000, deductions_minor: 0, fees_minor: 0, net_minor: 800_000, content_hash: pb0Hash, blocking: [], maker_member_id: M("mai"), submitted_at: vn("2026-11-14", "10:00"), approver_member_id: M("thao"), approved_hash: pb0Hash, approved_at: vn("2026-11-14", "15:00"), approval_invalidated_reason: null, dispatched_by: M("quang"), dispatched_at: vn("2026-11-15", "09:00"), historical: true, note: "Lịch sử mẫu (PAY-001). Không đặt khấu trừ mặc định cho lệnh mới.", created_at: vn("2026-11-14", "09:30"), updated_at: vn("2026-11-18", "16:00"), version: 5 },
    { id: "pb_001", tenant_id: T, code: "PB-001", state: "draft", period_code: "2026-11", currency: "VND", gross_minor: 800_000, deductions_minor: null, fees_minor: null, net_minor: null, content_hash: pb1Hash, blocking: [{ code: "tax_not_configured", label: "Khấu trừ thuế chưa được cấu hình xác nhận" }, { code: "payout_eligibility_not_confirmed", label: "Điều kiện chi và hồ sơ nhận tiền chưa xác nhận" }], maker_member_id: M("lananh"), submitted_at: null, approver_member_id: null, approved_hash: null, approved_at: null, approval_invalidated_reason: null, dispatched_by: null, dispatched_at: null, historical: false, note: "Đợt chi nháp: chưa reserve, chưa duyệt, chưa gửi.", created_at: vn("2026-11-23", "10:00"), updated_at: vn("2026-11-23", "10:00"), version: 1 }
  ];
  const payout_lines: Row[] = [
    { id: "pbl_000_1", tenant_id: T, batch_id: "pb_000", partner_id: P(1), statement_id: null, gross_minor: 800_000, deductions_minor: 0, fees_minor: 0, net_minor: 800_000, currency: "VND", profile_id: "ppf_001_v1", profile_version: 1, items: pb0Lines[0].items, status: "succeeded", external_ref: "PAYREQ-PB-000-P-001", source_version: 3, attempts: 1, last_error: null, hold_reason: null, updated_at: vn("2026-11-18", "16:00"), version: 4 },
    { id: "pbl_001_1", tenant_id: T, batch_id: "pb_001", partner_id: P(1), statement_id: "stm_001", gross_minor: 200_000, deductions_minor: null, fees_minor: null, net_minor: null, currency: "VND", profile_id: "ppf_001_v1", profile_version: 1, items: pb1Lines[0].items, status: "draft", external_ref: null, source_version: 0, attempts: 0, last_error: null, hold_reason: null, updated_at: vn("2026-11-23", "10:00"), version: 1 },
    { id: "pbl_001_2", tenant_id: T, batch_id: "pb_001", partner_id: P(2), statement_id: "stm_002", gross_minor: 600_000, deductions_minor: null, fees_minor: null, net_minor: null, currency: "VND", profile_id: "ppf_002_v1", profile_version: 1, items: pb1Lines[1].items, status: "draft", external_ref: null, source_version: 0, attempts: 0, last_error: null, hold_reason: null, updated_at: vn("2026-11-23", "10:00"), version: 1 }
  ];
  const payment_attempts: Row[] = [
    { id: "pay_001", tenant_id: T, code: "PAY-001", payout_line_id: "pbl_000_1", partner_id: P(1), external_ref: "PAYREQ-PB-000-P-001", request_hash: pb0Hash, provider_ref: "APP05-PAY-DEMO-001", status: "demo_confirmed", gross_minor: 800_000, deductions_minor: 0, fees_minor: 0, net_minor: 800_000, currency: "VND", source_version: 3, note: "Historical synthetic record only; does not configure deductions for new batches.", created_at: vn("2026-11-15", "09:00"), result_at: vn("2026-11-18", "16:00") }
  ];
  const payout_status_events: Row[] = [
    { id: "pse_001", tenant_id: T, payout_line_id: "pbl_000_1", external_ref: "PAYREQ-PB-000-P-001", status: "succeeded", source_version: 3, outcome: "applied", received_at: vn("2026-11-18", "16:00") }
  ];
  const sandbox_external: Row[] = [
    { id: "sbx_pay_001", tenant_id: T, connector: "app05", operation: "payout.request", request_key: "PAYREQ-PB-000-P-001", external_id: "APP05-PAY-DEMO-001", state: "succeeded", payload: { gross_minor: 800_000, net_minor: 800_000, source_version: 3 }, created_at: vn("2026-11-15", "09:00"), updated_at: vn("2026-11-18", "16:00") }
  ];

  // ----- Khiếu nại CASE-010, rủi ro RISK-008
  const disputes: Row[] = [
    { id: "dsp_010", tenant_id: T, code: "CASE-010", partner_id: P(4), object_ref: ORDER(10), order_line_id: LINE(10), statement_id: null, category: "attribution", description: "Đơn O-010 do tôi giới thiệu nhưng chưa được ghi nhận.", evidence_refs: ["EVD-RF-010"], state: "investigating", assignee_member_id: null, due_at: vn("2026-12-02", "17:00"), hold_minor: null, hold_scope: "Chỉ dòng O-010-L1 (chưa phát sinh Earn)", decision: null, ledger_impact: "Chưa có; kết luận đổi tiền phải qua quyết định và bút toán có nguồn", created_by: PM(4), created_via: "portal", injection_flags: [], created_at: vn("2026-11-19", "10:00"), updated_at: vn("2026-11-19", "10:00"), version: 1 }
  ];
  const risk_cases: Row[] = [
    { id: "rsk_008", tenant_id: T, code: "RISK-008", partner_id: P(4), order_line_ids: [LINE(8)], signals: [{ signal: "Cần đối chiếu danh tính", source: "App 05 · nguồn thanh toán (mô phỏng)", confidence: "trung bình", at: vn("2026-11-16", "10:05") }], hold_scope: "Dòng O-008-L1", hold_minor: 100_000, state: "investigating", owner_member_id: M("khoa"), review_due_at: vn("2026-11-30", "17:00"), partner_message: "Đơn O-008 đang được kiểm tra thêm thông tin; chúng tôi sẽ phản hồi trước 30/11/2026.", partner_response: null, decision: null, decision_reason: null, decided_by: null, decided_at: null, created_at: vn("2026-11-16", "10:05"), version: 1 }
  ];

  const source_aggregates: Row[] = ORDERS.map((o) => ({ tenant_id: T, aggregate_id: ORDER(o.n), last_version: o.R ? 3 : o.C ? 2 : 1, updated_at: o.refund_at ?? o.receipt_at ?? o.confirmed }));
  const code_sequences: Row[] = [
    ["P", 4], ["AP", 1], ["MB", 4], ["RF", 11], ["LNK", 3], ["LED", 0], ["ST", 2], ["PB", 1], ["CASE", 10], ["RISK", 8], ["ADJ", 0], ["LD", 10], ["AR", 0], ["EXC", 0], ["RCV", 0], ["APR", 0], ["PAY", 1], ["AS", 4], ["CP", 1], ["PRG", 2], ["QA", 0], ["PBL", 0]
  ].map(([prefix, v]) => ({ tenant_id: T, prefix, last_value: v }));

  return {
    programs, policy_versions, tier_rules, agreements, partners, partner_applications, application_revisions, partner_memberships, membership_events, agreement_acceptances,
    landings, campaigns, assets, referral_links, coupons, crm_customers, referrals, lead_cases, touchpoints,
    periods, order_lines, receipt_allocations, refund_allocations, source_event_inbox, source_aggregates, attribution_decisions, commission_entries,
    statements, payout_profiles, payout_settings, payout_batches, payout_lines, payment_attempts, payout_status_events, sandbox_external,
    disputes, risk_cases, code_sequences
  };
}
