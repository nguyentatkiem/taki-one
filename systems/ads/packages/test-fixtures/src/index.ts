/**
 * Bộ dữ liệu minh hoạ TAKI ADS AI OS. Tất cả tên, tài khoản, email, số điện thoại là giả (email @example.com).
 * Hai tenant cách ly; tenant demo có 9 tài khoản (3 mỗi nền tảng) với các tình huống:
 * read-only, token hết hạn, loại chiến dịch chưa hỗ trợ, chuyển đổi trễ, thiếu một ngày chi tiêu,
 * chiến dịch đang học, mẫu chưa duyệt, ưu đãi hết hạn, một đơn hai nền tảng cùng nhận,
 * refund đến muộn, action timeout nhưng đã áp dụng phía nền tảng, batch thành công một phần,
 * hai lệnh tranh cùng envelope (tạo bằng test).
 */
import { hashPayload } from "@taki/domain/hash";
import { ACCOUNTS, CAMPAIGNS, FACT_LIMITS, PROVIDER_OF, type CampaignSpec } from "./campaigns";
import { J, addDays, addHours, dateRange, mulberry32, splitInt, vnTime, type JsonValue } from "./util";
import { applyExtras } from "./extra";

export { J, splitInt, dateRange, vnTime } from "./util";
export { ACCOUNTS, CAMPAIGNS } from "./campaigns";

export type Rows = Record<string, Record<string, unknown>[]>;
export interface FixtureSet {
  anchor: string;
  tables: Rows; // theo thứ tự chèn an toàn khoá ngoại
  demoPlatformState: { provider: string; external_id: string; state: unknown; faults: unknown }[];
}

export const DEMO_ANCHOR = "2026-11-29T02:55:00Z"; // 09:55 giờ Việt Nam
export const T1 = "tn_taki_demo";
export const T2 = "tn_demo_b";
export const NOV_DAYS = dateRange("2026-11-01", "2026-11-29");
export const OCT_DAYS = dateRange("2026-10-01", "2026-10-31");

const M = 1_000_000n;

export const USERS = [
  { id: "usr_khanh", email: "nguyenkhanh@example.com", name: "Nguyễn Khánh", phone_masked: "09*** ***42" },
  { id: "usr_minhanh", email: "minhanh@example.com", name: "Trần Minh Anh", phone_masked: "09*** ***17" },
  { id: "usr_hoang", email: "hoang@example.com", name: "Lê Hoàng", phone_masked: "08*** ***55" },
  { id: "usr_thuha", email: "thuha@example.com", name: "Phạm Thu Hà", phone_masked: "03*** ***08" },
  { id: "usr_quang", email: "quang@example.com", name: "Đỗ Quang", phone_masked: "09*** ***63" },
  { id: "usr_lan", email: "lan@example.com", name: "Vũ Lan", phone_masked: "07*** ***21" },
  { id: "usr_nam", email: "nam@example.com", name: "Hoàng Nam", phone_masked: "09*** ***90" },
  { id: "usr_hanh", email: "hanh@example.com", name: "Bùi Hạnh", phone_masked: "08*** ***34" },
  { id: "usr_tuan", email: "tuan@example.com", name: "Ngô Tuấn", phone_masked: "03*** ***77" },
  { id: "usr_mai", email: "mai@example.com", name: "Đặng Mai", phone_masked: "09*** ***11" },
  { id: "usr_thanh", email: "lythanh@example.com", name: "Lý Thanh", phone_masked: "09*** ***05" }
];

export const DEMO_LOGINS = [
  { email: "nguyenkhanh@example.com", label: "Nguyễn Khánh · CEO + quản trị (2 doanh nghiệp)" },
  { email: "minhanh@example.com", label: "Trần Minh Anh · Marketing lead" },
  { email: "hoang@example.com", label: "Lê Hoàng · Media buyer (tạo đề xuất)" },
  { email: "quang@example.com", label: "Đỗ Quang · Kiểm duyệt nội dung" },
  { email: "lan@example.com", label: "Vũ Lan · Vận hành dữ liệu" },
  { email: "tuan@example.com", label: "Ngô Tuấn · Kiểm toán (chỉ xem)" },
  { email: "mai@example.com", label: "Đặng Mai · Media buyer chỉ brand AI Business Systems" },
  { email: "lythanh@example.com", label: "Lý Thanh · CEO doanh nghiệp B" }
];

export function buildFixtures(anchor = DEMO_ANCHOR): FixtureSet {
  const rnd = mulberry32(20261129);
  const t: Rows = {};
  const push = (table: string, row: Record<string, unknown>) => {
    (t[table] ??= []).push(row);
  };
  const ts = (iso: string) => iso;
  const now = anchor;

  // ---------- Tenants, users, memberships ----------
  push("tenants", { id: T1, name: "TAKI GROUP", legal_name: "Doanh nghiệp minh hoạ TAKI GROUP", sector: "Đào tạo và giải pháp AI cho doanh nghiệp", timezone: "Asia/Ho_Chi_Minh", currency: "VND", status: "active", four_eyes: true, is_demo: true, onboarding: J({ step: 6, completed: ["company", "brands", "knowledge", "connections", "crm", "goals"], skipped: [] }), created_at: "2026-09-01T02:00:00Z" });
  push("tenants", { id: T2, name: "Công ty Minh Hoạ B", legal_name: "Công ty Minh Hoạ B", sector: "Bán lẻ", timezone: "Asia/Ho_Chi_Minh", currency: "VND", status: "active", four_eyes: false, is_demo: true, onboarding: J({ step: 2, completed: ["company"], skipped: ["knowledge"] }), created_at: "2026-10-10T02:00:00Z" });
  for (const u of USERS) push("users", { ...u, created_at: "2026-09-01T02:00:00Z" });
  const mem = (id: string, tenant: string, user: string, roles: string[], scope: unknown = { brand_ids: null, account_ids: null }) =>
    push("memberships", { id, tenant_id: tenant, user_id: user, roles, scope_json: J(scope), status: "active", created_at: "2026-09-01T02:00:00Z" });
  mem("mem_khanh", T1, "usr_khanh", ["ceo", "tenant_admin"]);
  mem("mem_minhanh", T1, "usr_minhanh", ["marketing_lead"]);
  mem("mem_hoang", T1, "usr_hoang", ["media_buyer"]);
  mem("mem_thuha", T1, "usr_thuha", ["content_creator"]);
  mem("mem_quang", T1, "usr_quang", ["content_reviewer"]);
  mem("mem_lan", T1, "usr_lan", ["data_operator"]);
  mem("mem_nam", T1, "usr_nam", ["sales_manager"]);
  mem("mem_hanh", T1, "usr_hanh", ["finance"]);
  mem("mem_tuan", T1, "usr_tuan", ["auditor"]);
  mem("mem_mai", T1, "usr_mai", ["media_buyer"], { brand_ids: ["brand_abs"], account_ids: null });
  mem("mem_khanh_b", T2, "usr_khanh", ["viewer"]);
  mem("mem_thanh_b", T2, "usr_thanh", ["ceo", "tenant_admin"]);

  // ---------- Brands ----------
  push("brands", { id: "brand_academy", tenant_id: T1, name: "Taki Academy", parent_brand_id: null, owner_id: "usr_khanh", description: "Thương hiệu đào tạo (minh hoạ)", branches: J([{ name: "Hà Nội", address: "Hà Đông, Hà Nội", sales_capacity_daily: 6, staff: 8 }, { name: "TP HCM", address: "Quận 3, TP HCM", sales_capacity_daily: 4, staff: 5 }]), settings: J({ tone: "Rõ ràng, thực chiến", forbidden_claims: ["cam kết doanh thu", "đảm bảo thu nhập"] }), created_at: "2026-09-01T02:00:00Z" });
  push("brands", { id: "brand_abs", tenant_id: T1, name: "AI Business Systems", parent_brand_id: "brand_academy", owner_id: "usr_minhanh", description: "Dòng sản phẩm hệ thống AI cho doanh nghiệp (minh hoạ)", branches: J([{ name: "Hà Nội", address: "Hà Đông, Hà Nội", sales_capacity_daily: 6, staff: 6 }, { name: "TP HCM", address: "Quận 3, TP HCM", sales_capacity_daily: 3, staff: 4 }]), settings: J({ tone: "Chuyên gia, cụ thể", forbidden_claims: ["cam kết doanh thu"] }), created_at: "2026-09-01T02:00:00Z" });
  push("brands", { id: "brand_b1", tenant_id: T2, name: "Thương hiệu B1", parent_brand_id: null, owner_id: "usr_thanh", description: "Minh hoạ tenant B", branches: J([]), settings: J({}), created_at: "2026-10-10T02:00:00Z" });
  push("brands", { id: "brand_b2", tenant_id: T2, name: "Thương hiệu B2", parent_brand_id: null, owner_id: "usr_thanh", description: "Minh hoạ tenant B", branches: J([]), settings: J({}), created_at: "2026-10-10T02:00:00Z" });

  // ---------- Products, versions, offers ----------
  push("products", { id: "prd_abs", tenant_id: T1, brand_id: "brand_abs", sku: "ABS-01", name: "AI Business Systems", price_minor: 6n * M, variable_cost_minor: 3_600_000n, currency: "VND", capacity_daily: 9, inventory: null, status: "active", current_version: 2, created_at: "2026-09-01T02:00:00Z" });
  push("products", { id: "prd_mkt", tenant_id: T1, brand_id: "brand_academy", sku: "MKT-AI-01", name: "Khoá AI Marketing thực chiến (minh hoạ)", price_minor: 4n * M, variable_cost_minor: 2_400_000n, currency: "VND", capacity_daily: 20, inventory: null, status: "active", current_version: 1, created_at: "2026-09-01T02:00:00Z" });
  push("products", { id: "prd_coach", tenant_id: T1, brand_id: "brand_academy", sku: "COACH-CEO-01", name: "Gói coaching CEO (minh hoạ)", price_minor: 25n * M, variable_cost_minor: 10n * M, currency: "VND", capacity_daily: 1, inventory: 6, status: "active", current_version: 1, created_at: "2026-09-01T02:00:00Z" });
  push("products", { id: "prd_b1", tenant_id: T2, brand_id: "brand_b1", sku: "B1-01", name: "Sản phẩm B1 (minh hoạ)", price_minor: 2n * M, variable_cost_minor: 1_200_000n, currency: "VND", capacity_daily: 30, inventory: 400, status: "active", current_version: 1, created_at: "2026-10-10T02:00:00Z" });
  push("product_versions", { id: "pv_abs_1", tenant_id: T1, product_id: "prd_abs", version_no: 1, effective_at: "2026-09-01T00:00:00Z", values_json: J({ price_minor: "5900000", variable_cost_minor: "3600000" }), verified_by: "usr_hanh", reason: "Giá khởi tạo theo brochure tháng 9", created_at: "2026-09-01T02:00:00Z" });
  push("product_versions", { id: "pv_abs_2", tenant_id: T1, product_id: "prd_abs", version_no: 2, effective_at: "2026-10-01T00:00:00Z", values_json: J({ price_minor: "6000000", variable_cost_minor: "3600000" }), verified_by: "usr_hanh", reason: "Bảng giá 2026 cập nhật từ 01/10", created_at: "2026-09-28T02:00:00Z" });
  push("product_versions", { id: "pv_mkt_1", tenant_id: T1, product_id: "prd_mkt", version_no: 1, effective_at: "2026-09-01T00:00:00Z", values_json: J({ price_minor: "4000000", variable_cost_minor: "2400000" }), verified_by: "usr_hanh", reason: "Khởi tạo", created_at: "2026-09-01T02:00:00Z" });
  push("product_versions", { id: "pv_coach_1", tenant_id: T1, product_id: "prd_coach", version_no: 1, effective_at: "2026-09-01T00:00:00Z", values_json: J({ price_minor: "25000000", variable_cost_minor: "10000000" }), verified_by: "usr_hanh", reason: "Khởi tạo", created_at: "2026-09-01T02:00:00Z" });
  push("offers", { id: "off_nov", tenant_id: T1, product_id: "prd_abs", name: "Ưu đãi Tháng 11: tặng buổi triển khai 1-1", start_at: "2026-10-31T17:00:00Z", end_at: "2026-11-30T16:59:59Z", conditions: "Áp dụng khi thanh toán trong tháng 11", discount_minor: 0n, status: "active", claim_ids: ["clm_offer_nov"], created_at: "2026-10-25T02:00:00Z" });
  push("offers", { id: "off_oct", tenant_id: T1, product_id: "prd_abs", name: "Ưu đãi Tháng 10: giảm 500.000đ", start_at: "2026-09-30T17:00:00Z", end_at: "2026-10-31T16:59:59Z", conditions: "Thanh toán trong tháng 10", discount_minor: 500_000n, status: "expired", claim_ids: ["clm_offer_oct"], created_at: "2026-09-25T02:00:00Z" });
  push("offers", { id: "off_dec", tenant_id: T1, product_id: "prd_abs", name: "Ưu đãi Tháng 12 (nháp)", start_at: "2026-11-30T17:00:00Z", end_at: "2026-12-31T16:59:59Z", conditions: "Đang soạn, chưa có claim xác minh", discount_minor: 300_000n, status: "draft", claim_ids: [], created_at: "2026-11-27T02:00:00Z" });

  // ---------- Knowledge ----------
  const docs = [
    { id: "doc_price_2026", title: "Bảng giá AI Business Systems 2026.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", state: "reviewed", product_id: "prd_abs", effective_from: "2026-10-01", expires_at: "2026-12-31", size: 48_210 },
    { id: "doc_brochure", title: "Brochure AI Business Systems.pdf", mime: "application/pdf", state: "indexed", product_id: "prd_abs", effective_from: "2026-09-01", expires_at: null, size: 2_184_330 },
    { id: "doc_offer_nov", title: "Ưu đãi Tháng 11.pdf", mime: "application/pdf", state: "reviewed", product_id: "prd_abs", effective_from: "2026-11-01", expires_at: "2026-11-30", size: 310_552 },
    { id: "doc_warranty", title: "Chính sách bảo hành và hỗ trợ.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", state: "reviewed", product_id: "prd_abs", effective_from: "2026-09-01", expires_at: null, size: 64_120 },
    { id: "doc_sales_script", title: "Kịch bản tư vấn khách SME.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", state: "indexed", product_id: null, effective_from: "2026-09-15", expires_at: null, size: 51_900 },
    { id: "doc_case", title: "Case study khách hàng (minh hoạ).pdf", mime: "application/pdf", state: "extracting", product_id: "prd_abs", effective_from: "2026-11-20", expires_at: null, size: 1_420_004 },
    { id: "doc_ad_policy", title: "Quy định nội dung quảng cáo nội bộ.pdf", mime: "application/pdf", state: "reviewed", product_id: null, effective_from: "2026-09-01", expires_at: null, size: 220_871 },
    { id: "doc_capacity", title: "Năng lực đội sales theo chi nhánh.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", state: "reviewed", product_id: null, effective_from: "2026-11-01", expires_at: "2026-11-30", size: 22_310 },
    { id: "doc_offer_oct", title: "Ưu đãi Tháng 10.pdf", mime: "application/pdf", state: "reviewed", product_id: "prd_abs", effective_from: "2026-10-01", expires_at: "2026-10-31", size: 295_100 }
  ];
  docs.forEach((d, i) => push("documents", { id: d.id, tenant_id: T1, title: d.title, storage_key: `${T1}/documents/${d.id}`, mime: d.mime, size_bytes: BigInt(d.size), checksum: hashPayload({ d: d.id }), state: d.state, source_uri: null, product_id: d.product_id, effective_from: d.effective_from, expires_at: d.expires_at, uploaded_by: i % 2 ? "usr_minhanh" : "usr_lan", created_at: addDays("2026-09-01T03:00:00Z", i * 7) }));
  push("documents", { id: "doc_b_catalog", tenant_id: T2, title: "Catalog B1.pdf", storage_key: `${T2}/documents/doc_b_catalog`, mime: "application/pdf", size_bytes: 120_000n, checksum: hashPayload({ d: "b" }), state: "reviewed", source_uri: null, product_id: "prd_b1", effective_from: "2026-10-10", expires_at: null, uploaded_by: "usr_thanh", created_at: "2026-10-12T02:00:00Z" });

  const claim = (id: string, doc: string, subject: string, key: string, value: string, span: string, from: string, until: string | null, verification: string, product: string | null = "prd_abs") =>
    push("knowledge_claims", { id, tenant_id: T1, document_id: doc, product_id: product, subject, claim_key: key, value, source_span: span, valid_from: from, valid_until: until, verification, reviewer_id: verification === "verified" ? "usr_quang" : null, reviewed_at: verification === "verified" ? "2026-11-02T03:00:00Z" : null, created_at: "2026-10-01T03:00:00Z" });
  claim("clm_price_6m", "doc_price_2026", "Giá AI Business Systems", "price.ABS-01", "6.000.000 đ", "Trang 1, dòng 4: Gói AI Business Systems - 6.000.000 đ/khoá", "2026-10-01", "2026-12-31", "conflict");
  claim("clm_price_59m", "doc_brochure", "Giá AI Business Systems", "price.ABS-01", "5.900.000 đ", "Trang 6: Học phí trọn gói 5.900.000 đ", "2026-09-01", null, "conflict");
  claim("clm_offer_nov", "doc_offer_nov", "Ưu đãi tháng 11", "offer.nov", "Tặng 1 buổi triển khai 1-1 khi thanh toán trong tháng 11", "Trang 1: điều kiện áp dụng", "2026-11-01", "2026-11-30", "verified");
  claim("clm_offer_oct", "doc_offer_oct", "Ưu đãi tháng 10", "offer.oct", "Giảm 500.000 đ khi thanh toán trong tháng 10", "Trang 1", "2026-10-01", "2026-10-31", "expired");
  claim("clm_warranty", "doc_warranty", "Hỗ trợ sau khoá", "support.period", "Hỗ trợ triển khai 30 ngày sau khoá học", "Mục 2.1", "2026-09-01", null, "verified");
  claim("clm_modules", "doc_brochure", "Nội dung khoá", "curriculum.modules", "8 module: chẩn đoán, dữ liệu, tự động hoá, báo cáo, bán hàng, chăm sóc, đội ngũ, vận hành", "Trang 3-5", "2026-09-01", null, "verified");
  claim("clm_format", "doc_brochure", "Hình thức học", "delivery.format", "Học trực tiếp 2 ngày và thực hành trên dữ liệu doanh nghiệp", "Trang 2", "2026-09-01", null, "verified");
  claim("clm_testimonial", "doc_case", "Testimonial học viên", "testimonial.case_01", "Học viên minh hoạ báo giảm thời gian làm báo cáo", "Trang 2 (chưa có giấy đồng ý sử dụng)", "2026-11-20", null, "unverified");
  claim("clm_revenue_300", "doc_case", "Tuyên bố tăng doanh thu", "claim.revenue_growth", "Tăng doanh thu 300%", "Trang 4, không có số liệu gốc", "2026-11-20", null, "rejected");
  claim("clm_capacity_hn", "doc_capacity", "Năng lực sales Hà Nội", "capacity.sales.hn", "6 tư vấn/ngày", "Sheet 1, ô B4", "2026-11-01", "2026-11-30", "verified", null);
  claim("clm_capacity_hcm", "doc_capacity", "Năng lực sales TP HCM", "capacity.sales.hcm", "3 tư vấn/ngày", "Sheet 1, ô B5", "2026-11-01", "2026-11-30", "verified", null);
  claim("clm_policy_noguarantee", "doc_ad_policy", "Quy định cam kết", "policy.no_income_guarantee", "Không dùng câu cam kết doanh thu hoặc thu nhập", "Điều 3", "2026-09-01", null, "verified", null);
  claim("clm_sales_objection", "doc_sales_script", "Xử lý phản đối giá", "sales.objection.price", "So sánh chi phí nhân sự làm báo cáo thủ công với học phí", "Mục 4", "2026-09-15", null, "unverified", null);
  push("knowledge_conflicts", { id: "cf_price_abs", tenant_id: T1, claim_ids: ["clm_price_59m", "clm_price_6m"], subject: "Giá AI Business Systems (SKU ABS-01)", impact_scope: "Chặn xuất bản mẫu quảng cáo có nhắc giá; báo cáo không bị ảnh hưởng", state: "open", resolution: null, created_at: "2026-11-18T03:00:00Z" });
  push("knowledge_conflicts", { id: "cf_support_old", tenant_id: T1, claim_ids: ["clm_warranty"], subject: "Thời gian hỗ trợ sau khoá", impact_scope: "Mẫu nhắc thời gian hỗ trợ", state: "resolved", resolution: J({ chosen_claim_id: "clm_warranty", reason: "Chính sách bảo hành bản 2026 là nguồn chính thức", effective_at: "2026-09-01" }), resolved_by: "usr_quang", resolved_at: "2026-10-05T03:00:00Z", created_at: "2026-10-03T03:00:00Z" });
  const chunk = (id: string, doc: string, text: string, product: string | null, until: string | null) =>
    push("knowledge_chunks", { id, tenant_id: T1, document_id: doc, product_id: product, text, valid_until: until, tokens: text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1) });
  chunk("chk_1", "doc_price_2026", "Gói AI Business Systems học phí 6.000.000 đồng mỗi khoá, áp dụng từ 01/10/2026.", "prd_abs", "2026-12-31");
  chunk("chk_2", "doc_brochure", "Học phí trọn gói AI Business Systems 5.900.000 đồng (brochure tháng 9).", "prd_abs", null);
  chunk("chk_3", "doc_offer_nov", "Ưu đãi tháng 11: tặng 1 buổi triển khai 1-1 khi thanh toán trong tháng 11.", "prd_abs", "2026-11-30");
  chunk("chk_4", "doc_offer_oct", "Ưu đãi tháng 10: giảm 500.000 đồng khi thanh toán trong tháng 10.", "prd_abs", "2026-10-31");
  chunk("chk_5", "doc_warranty", "Hỗ trợ triển khai 30 ngày sau khoá học, qua nhóm hỗ trợ và buổi hỏi đáp.", "prd_abs", null);
  chunk("chk_6", "doc_capacity", "Năng lực sales: Hà Nội 6 tư vấn mỗi ngày, TP HCM 3 tư vấn mỗi ngày trong tháng 11.", null, "2026-11-30");
  chunk("chk_7", "doc_ad_policy", "Không dùng câu cam kết doanh thu hoặc thu nhập trong quảng cáo. Mọi con số cần nguồn.", null, null);
  chunk("chk_8", "doc_sales_script", "Khi khách phản đối giá, so sánh chi phí nhân sự làm báo cáo thủ công với học phí.", null, null);

  // ---------- Connections, accounts, capabilities ----------
  const conn = (id: string, tenant: string, provider: string, label: string, status: string, scopes: string[]) =>
    push("connections", { id, tenant_id: tenant, provider, label, secret_ref: `demo://${id}`, status, granted_scopes: scopes, is_demo: true, created_by: tenant === T1 ? "usr_khanh" : "usr_thanh", created_at: "2026-09-02T02:00:00Z" });
  conn("conn_meta", T1, "meta", "Meta Business (demo)", "healthy", ["ads_read", "ads_management"]);
  conn("conn_tiktok", T1, "tiktok", "TikTok Business (demo)", "healthy", ["report.read", "campaign.write"]);
  conn("conn_tiktok_video", T1, "tiktok", "TikTok Video (demo)", "expired", ["report.read"]);
  conn("conn_google", T1, "google", "Google Ads MCC (demo)", "healthy", ["adwords.read", "adwords.write"]);
  conn("conn_ga4", T1, "ga4", "GA4 · taki demo", "healthy", ["analytics.read"]);
  conn("conn_crm", T1, "crm", "CRM bán hàng (demo)", "healthy", ["leads.read", "orders.read"]);
  conn("conn_orders", T1, "orders", "ERP đơn hàng (demo)", "pending", []);
  conn("conn_b_meta", T2, "meta", "Meta B (demo)", "healthy", ["ads_read"]);
  conn("conn_b_google", T2, "google", "Google B (demo)", "healthy", ["adwords.read"]);

  for (const a of ACCOUNTS) {
    push("ad_accounts", { id: a.id, tenant_id: T1, connection_id: a.conn, brand_id: a.brand, provider: a.provider, external_id: a.external_id, name: a.name, currency: "VND", timezone: "Asia/Ho_Chi_Minh", connection_state: a.state, write_enabled: a.write, autonomy: a.autonomy, last_sync_at: a.id === "acc_tt_video" ? "2026-11-24T20:00:00Z" : a.id === "acc_tt_lead" ? "2026-11-29T02:10:00Z" : "2026-11-29T02:50:00Z", notes: null, created_at: "2026-09-02T02:00:00Z" });
  }
  push("ad_accounts", { id: "acc_b_meta", tenant_id: T2, connection_id: "conn_b_meta", brand_id: "brand_b1", provider: "meta", external_id: "act_demo_b_200001", name: "B · Meta", currency: "VND", timezone: "Asia/Ho_Chi_Minh", connection_state: "healthy", write_enabled: false, autonomy: "observation", last_sync_at: "2026-11-29T02:40:00Z", created_at: "2026-10-10T02:00:00Z" });
  push("ad_accounts", { id: "acc_b_google", tenant_id: T2, connection_id: "conn_b_google", brand_id: "brand_b2", provider: "google", external_id: "gg-demo-b-0001", name: "B · Google", currency: "VND", timezone: "Asia/Ho_Chi_Minh", connection_state: "healthy", write_enabled: false, autonomy: "observation", last_sync_at: "2026-11-29T02:40:00Z", created_at: "2026-10-10T02:00:00Z" });

  type Cap = Record<string, { state: string; reason: string }>;
  const S = (reason = "Đã kiểm tra trên tài khoản demo") => ({ state: "supported", reason });
  const U = (reason: string) => ({ state: "unknown", reason });
  const N = (reason: string) => ({ state: "unsupported", reason });
  const R = (reason: string) => ({ state: "requires_access", reason });
  const metaFull: Cap = { read_insights: S(), read_entities: S(), create_campaign: S(), update_budget: S(), pause_entity: S(), create_creative: S(), upload_conversion: U("Cần xác minh cấu hình Conversions API của doanh nghiệp"), manage_rules: R("Chưa cấp quyền quản lý quy tắc"), retrieve_recommendations: N("Không dùng trong bản đầu") };
  const caps: Record<string, Cap> = {
    acc_meta_hn: metaFull,
    acc_meta_hcm: metaFull,
    acc_meta_rmk: { read_insights: S(), read_entities: S(), create_campaign: R("Kết nối chỉ được cấp quyền đọc"), update_budget: R("Kết nối chỉ được cấp quyền đọc"), pause_entity: R("Kết nối chỉ được cấp quyền đọc"), create_creative: R("Kết nối chỉ được cấp quyền đọc"), upload_conversion: R("Kết nối chỉ được cấp quyền đọc"), manage_rules: R("Kết nối chỉ được cấp quyền đọc"), retrieve_recommendations: N("Không dùng trong bản đầu") },
    acc_tt_main: { read_insights: S(), read_entities: S(), create_campaign: S(), update_budget: S(), pause_entity: S(), create_creative: S(), upload_conversion: U("Cần xác minh Events API và sự đồng ý"), manage_rules: U("Cần kiểm tra Automated Rules API và điều kiện use case"), retrieve_recommendations: N("Không dùng trong bản đầu") },
    acc_tt_video: { read_insights: R("Token hết hạn từ 25/11, cần uỷ quyền lại"), read_entities: R("Token hết hạn"), create_campaign: R("Token hết hạn"), update_budget: R("Token hết hạn"), pause_entity: R("Token hết hạn"), create_creative: R("Token hết hạn"), upload_conversion: R("Token hết hạn"), manage_rules: R("Token hết hạn"), retrieve_recommendations: N("Không dùng trong bản đầu") },
    acc_tt_lead: { read_insights: S(), read_entities: S(), create_campaign: S(), update_budget: S(), pause_entity: S(), create_creative: S(), upload_conversion: U("Cần xác minh Events API và sự đồng ý"), manage_rules: U("Cần kiểm tra Automated Rules API và điều kiện use case"), retrieve_recommendations: N("Không dùng trong bản đầu") },
    acc_gg_search: { read_insights: S(), read_entities: S(), create_campaign: S(), update_budget: S(), pause_entity: S(), create_creative: S(), upload_conversion: U("Cần xác minh cơ chế offline conversion hiện hành (Data Manager API)"), manage_rules: N("Không quản lý quy tắc Google từ hệ thống ở bản đầu"), retrieve_recommendations: U("Chưa kiểm thử Recommendations API") },
    acc_gg_yt: { read_insights: S(), read_entities: S(), create_campaign: N("Loại chiến dịch Video chưa hỗ trợ tạo từ hệ thống"), update_budget: U("Loại chiến dịch Video chưa kiểm thử đổi ngân sách với API version hiện tại"), pause_entity: S(), create_creative: N("Chưa hỗ trợ tài sản video"), upload_conversion: U("Cần xác minh cơ chế offline conversion hiện hành"), manage_rules: N("Không dùng"), retrieve_recommendations: U("Chưa kiểm thử") },
    acc_gg_academy: { read_insights: S(), read_entities: S(), create_campaign: S(), update_budget: S(), pause_entity: S(), create_creative: S(), upload_conversion: U("Cần xác minh cơ chế offline conversion hiện hành"), manage_rules: N("Không dùng"), retrieve_recommendations: U("Chưa kiểm thử") }
  };
  for (const [acc, cap] of Object.entries(caps)) {
    const expired = acc === "acc_tt_video";
    push("capability_snapshots", { id: `cap_${acc}`, tenant_id: T1, account_id: acc, api_version: `demo-${PROVIDER_OF[acc]}-adapter-1`, capabilities: J(cap), checked_at: expired ? "2026-11-25T01:00:00Z" : addHours(now, -2), expires_at: expired ? "2026-11-26T01:00:00Z" : addHours(now, 22), created_at: addHours(now, -2) });
  }
  for (const acc of ["acc_b_meta", "acc_b_google"]) {
    push("capability_snapshots", { id: `cap_${acc}`, tenant_id: T2, account_id: acc, api_version: "demo-adapter-1", capabilities: J({ read_insights: S(), read_entities: S(), update_budget: R("Chỉ đọc"), pause_entity: R("Chỉ đọc"), create_campaign: R("Chỉ đọc"), create_creative: R("Chỉ đọc"), upload_conversion: R("Chỉ đọc"), manage_rules: N("Không dùng"), retrieve_recommendations: N("Không dùng") }), checked_at: addHours(now, -3), expires_at: addHours(now, 21), created_at: addHours(now, -3) });
  }

  // ---------- Ad entities ----------
  const demoState: FixtureSet["demoPlatformState"] = [];
  const entity = (row: Record<string, unknown>) => push("ad_entities", row);
  const childLabel: Record<string, string> = { meta: "ad_set", tiktok: "ad_group", google: "ad_group" };
  const adIds: Record<string, string[]> = {};
  for (const c of CAMPAIGNS) {
    const prov = PROVIDER_OF[c.account];
    const ext = `${prov}-cmp-${c.id.replace(/^cmp_/, "")}`;
    const config = { daily_budget_minor: c.daily_budget.toString(), status: c.delivery_status, bid_strategy: c.bid_strategy, objective: c.objective, schedule: { start: "2026-10-01", timezone: "Asia/Ho_Chi_Minh" } };
    entity({ id: c.id, tenant_id: T1, account_id: c.account, external_id: ext, parent_id: null, entity_type: "campaign", name: c.name, objective: c.objective, campaign_type: c.campaign_type, delivery_status: c.delivery_status, learning_state: c.learning_state, daily_budget_minor: c.daily_budget, lifetime_budget_minor: null, bid_strategy: c.bid_strategy, currency: "VND", product_id: c.product, config: J(config), config_hash: hashPayload(config), config_version: c.config_version, automation_owner: c.id === "cmp_meta_hn_lead" ? "rule:rule_scale_meta" : c.id === "cmp_gg_search_generic" ? "native:Target CPA" : "human", experiment_lock_id: c.id === "cmp_tt_main_hook" ? "exp_hook_ab" : null, created_at: "2026-10-01T02:00:00Z" });
    // Search thương hiệu: nền tảng đã áp dụng 250.000 nhưng hệ thống chưa xác minh (lệnh timeout đang chờ đối soát)
    demoState.push({ provider: prov, external_id: ext, state: { daily_budget_minor: c.id === "cmp_gg_search_brand" ? "250000" : c.daily_budget.toString(), status: c.delivery_status === "unknown" ? "active" : c.delivery_status, review_status: "approved" }, faults: c.id === "cmp_gg_search_brand" ? { timeout_after_apply: true } : c.id === "cmp_gg_yt_video" ? { reject_increase: "permissions" } : c.id === "cmp_tt_main_offer" ? { rate_limit_once: true } : {} });
    adIds[c.id] = [];
    for (let s = 1; s <= 2; s++) {
      const setId = `${c.id}_set${s}`;
      const setName = s === 1 ? (prov === "google" ? "Nhóm từ khoá chính" : "Chủ doanh nghiệp 28-55") : prov === "google" ? "Nhóm từ khoá mở rộng" : "Tương tự khách đã mua";
      const sc = { audience: setName };
      entity({ id: setId, tenant_id: T1, account_id: c.account, external_id: `${ext}-s${s}`, parent_id: c.id, entity_type: childLabel[prov], name: setName, objective: null, campaign_type: null, delivery_status: "active", learning_state: c.learning_state, daily_budget_minor: null, lifetime_budget_minor: null, bid_strategy: null, currency: "VND", product_id: c.product, config: J(sc), config_hash: hashPayload(sc), config_version: 1, automation_owner: "human", experiment_lock_id: null, created_at: "2026-10-01T02:00:00Z" });
      for (let a = 1; a <= 2; a++) {
        const adId = `${setId}_ad${a}`;
        const adName = [`Hook: 3 giờ mỗi ngày cho báo cáo`, `Kết quả sau 30 ngày áp dụng`, `Ưu đãi tháng 11`, `Video học viên chia sẻ`][(s - 1) * 2 + (a - 1)];
        const ac = { creative_id: ["crv_hook_report", "crv_result_30", "crv_offer_nov", "crv_tiktok_5jobs"][(s - 1) * 2 + (a - 1)] };
        entity({ id: adId, tenant_id: T1, account_id: c.account, external_id: `${ext}-s${s}-a${a}`, parent_id: setId, entity_type: "ad", name: adName, objective: null, campaign_type: null, delivery_status: a === 2 && s === 2 && c.id === "cmp_meta_hcm_lead" ? "paused" : "active", learning_state: null, daily_budget_minor: null, lifetime_budget_minor: null, bid_strategy: null, currency: "VND", product_id: c.product, config: J(ac), config_hash: hashPayload(ac), config_version: 1, automation_owner: "human", experiment_lock_id: null, created_at: "2026-10-01T02:00:00Z" });
        adIds[c.id].push(adId);
        demoState.push({ provider: prov, external_id: `${ext}-s${s}-a${a}`, state: { status: "active", review_status: "approved" }, faults: c.id === "cmp_meta_hcm_lead" && s === 2 && a === 1 ? { reject_pause: "permissions" } : {} });
      }
    }
  }
  // Từ khoá Google generic (đề xuất tạm dừng 5 từ khoá hiệu suất thấp)
  const keywords = [
    ["phần mềm ai doanh nghiệp", 2_100_000n, 31], ["ai cho doanh nghiệp nhỏ", 1_900_000n, 26], ["tự động hoá báo cáo", 1_700_000n, 22], ["khoá học ai", 1_500_000n, 14],
    ["ai miễn phí", 1_200_000n, 0], ["chatgpt tiếng việt", 1_100_000n, 1], ["phần mềm crm free", 1_000_000n, 0], ["học ai online", 1_300_000n, 2], ["ai viết content", 1_200_000n, 1]
  ] as const;
  keywords.forEach(([kw, spend, ql], i) => {
    const cfg = { text: kw, match: "phrase", status: "active", period_spend_minor: spend.toString(), period_qualified_leads: ql };
    entity({ id: `kw_${i + 1}`, tenant_id: T1, account_id: "acc_gg_search", external_id: `google-kw-${i + 1}`, parent_id: "cmp_gg_search_generic_set1", entity_type: "keyword", name: kw, objective: null, campaign_type: null, delivery_status: "active", learning_state: null, daily_budget_minor: null, lifetime_budget_minor: null, bid_strategy: null, currency: "VND", product_id: "prd_abs", config: J(cfg), config_hash: hashPayload(cfg), config_version: 1, automation_owner: "native:Target CPA", experiment_lock_id: null, created_at: "2026-10-01T02:00:00Z" });
    demoState.push({ provider: "google", external_id: `google-kw-${i + 1}`, state: { status: "active" }, faults: {} });
  });
  // Tenant B
  const bCampaigns = [
    { id: "cmp_b_meta_1", account: "acc_b_meta", name: "B1 Chuyển đổi", budget: 500_000n, spend: 9n * M },
    { id: "cmp_b_meta_2", account: "acc_b_meta", name: "B1 Remarketing", budget: 200_000n, spend: 2n * M },
    { id: "cmp_b_gg_1", account: "acc_b_google", name: "B2 Search", budget: 300_000n, spend: 4n * M }
  ];
  for (const c of bCampaigns) {
    const cfg = { daily_budget_minor: c.budget.toString(), status: "active" };
    entity({ id: c.id, tenant_id: T2, account_id: c.account, external_id: `b-${c.id}`, parent_id: null, entity_type: "campaign", name: c.name, objective: "Chuyển đổi", campaign_type: "Conversions", delivery_status: "active", learning_state: "stable", daily_budget_minor: c.budget, lifetime_budget_minor: null, bid_strategy: "Chi phí thấp nhất", currency: "VND", product_id: "prd_b1", config: J(cfg), config_hash: hashPayload(cfg), config_version: 1, automation_owner: "human", experiment_lock_id: null, created_at: "2026-10-10T02:00:00Z" });
  }

  // ---------- Config change history (S10) ----------
  const change = (id: string, entity_id: string, source: string, actor: string, field: string, before: string, after: string, ver: number, at: string) =>
    push("config_changes", { id, tenant_id: T1, entity_id, source, actor, field, before_value: before, after_value: after, config_version: ver, occurred_at: at });
  change("chg_1", "cmp_meta_hn_lead", "human", "Lê Hoàng", "daily_budget_minor", "1500000", "1800000", 15, "2026-11-12T03:10:00Z");
  change("chg_2", "cmp_meta_hn_lead", "native", "Meta Advantage+", "placements", "thủ công", "tự động", 16, "2026-11-18T08:00:00Z");
  change("chg_3", "cmp_meta_hn_lead", "system", "Gateway · ap_hist_001", "daily_budget_minor", "1800000", "2000000", 17, "2026-11-22T03:00:00Z");
  change("chg_4", "cmp_meta_hcm_lead", "system", "Gateway · ap_hist_verified", "daily_budget_minor", "500000", "600000", 9, "2026-11-20T03:30:00Z");
  change("chg_5", "cmp_gg_search_generic", "native", "Google Target CPA", "bid_strategy", "Maximize conversions", "Target CPA", 8, "2026-11-05T02:00:00Z");

  // ---------- Data sources & sync ----------
  const src = (id: string, connection: string | null, type: string, name: string, cadence: number, watermark: string | null, status: string, policy: Record<string, number>, mapping: Record<string, unknown> = {}) =>
    push("data_sources", { id, tenant_id: T1, connection_id: connection, connector_type: type, name, mapping_version: 3, mapping: J(mapping), cadence_minutes: cadence, watermark, status, currency: "VND", timezone: "Asia/Ho_Chi_Minh", quality_policy: J(policy), created_at: "2026-09-02T02:00:00Z" });
  const pol = (fresh: number, comp = 1, dup = 0.01, rec = 0.03) => ({ max_freshness_hours: fresh, min_completeness: comp, max_duplicate_ratio: dup, max_reconciliation_delta: rec, version: 2 });
  src("src_meta", "conn_meta", "meta_insights", "Meta Ads · số liệu", 60, "2026-11-29T02:50:00Z", "connected", pol(6));
  src("src_tiktok", "conn_tiktok", "tiktok_reporting", "TikTok Ads · số liệu", 120, "2026-11-29T02:10:00Z", "connected", pol(8));
  src("src_tiktok_conv", "conn_tiktok", "tiktok_conversions", "TikTok · chuyển đổi lead form", 120, "2026-11-26T22:00:00Z", "delayed", pol(24));
  src("src_google", "conn_google", "google_ads_reporting", "Google Ads · số liệu", 60, "2026-11-29T02:50:00Z", "connected", pol(6));
  src("src_ga4", "conn_ga4", "ga4", "GA4 · phiên và mục tiêu", 240, "2026-11-29T01:00:00Z", "connected", pol(12, 0.98, 0.02, 0.1));
  src("src_crm", "conn_crm", "crm", "CRM · lead và đơn hàng", 30, "2026-11-29T02:45:00Z", "connected", pol(2, 1, 0.005, 0.01), { lead_id: "crm_id", status: "lead_status", event_id: "source_event_id", currency: "VND" });
  src("src_orders", "conn_orders", "erp_orders", "ERP · đơn hàng", 60, null, "needs_mapping", pol(4), { order_id: null, amount: null });
  src("src_webhook", null, "webhook", "Webhook form website", 5, "2026-11-29T02:52:00Z", "connected", pol(1, 1, 0, 0.05));
  push("data_sources", { id: "src_b_meta", tenant_id: T2, connection_id: "conn_b_meta", connector_type: "meta_insights", name: "B · Meta", mapping_version: 1, mapping: J({}), cadence_minutes: 120, watermark: "2026-11-29T02:40:00Z", status: "connected", currency: "VND", timezone: "Asia/Ho_Chi_Minh", quality_policy: J(pol(8)), created_at: "2026-10-10T02:00:00Z" });

  const job = (id: string, source: string, state: string, start: string, end: string, accepted: number, rejected: number, created: string, samples: unknown[] = [], reason = "Lịch định kỳ") =>
    push("sync_jobs", { id, tenant_id: T1, source_id: source, window_start: start, window_end: end, cursor: null, watermark: created, state, accepted, rejected, error_samples: J(samples), request_id: `req_${id}`, snapshot_id: state === "failed" ? null : `snap_${id}`, requested_by: "system", reason, created_at: created, started_at: created, finished_at: addHours(created, 0.05), updated_at: addHours(created, 0.05) });
  job("sync_meta_0250", "src_meta", "success", "2026-11-27", "2026-11-29", 1248, 0, "2026-11-29T02:50:00Z");
  job("sync_google_0250", "src_google", "partial", "2026-11-27", "2026-11-29", 862, 14, "2026-11-29T02:50:00Z", [{ code: "MISSING_DAY", message: "Tài khoản Taki Academy · Search thiếu số liệu ngày 28/11" }]);
  job("sync_tiktok_0210", "src_tiktok", "success", "2026-11-27", "2026-11-29", 640, 0, "2026-11-29T02:10:00Z");
  job("sync_tiktok_conv_0210", "src_tiktok_conv", "partial", "2026-11-24", "2026-11-29", 212, 96, "2026-11-29T02:10:00Z", [{ code: "CONVERSION_DELAYED", message: "Nền tảng chưa trả chuyển đổi sau 26/11 22:00" }]);
  job("sync_tiktok_video_fail", "src_tiktok", "failed", "2026-11-25", "2026-11-29", 0, 0, "2026-11-29T02:10:00Z", [{ code: "AUTH_EXPIRED", message: "Token tài khoản TikTok · Video đã hết hạn" }]);
  job("sync_crm_0245", "src_crm", "success", "2026-11-28", "2026-11-29", 318, 0, "2026-11-29T02:45:00Z");
  job("sync_crm_0215", "src_crm", "success", "2026-11-28", "2026-11-29", 305, 2, "2026-11-29T02:15:00Z", [{ code: "DUPLICATE_EVENT", message: "2 sự kiện trùng event_id đã bỏ qua" }]);
  job("sync_ga4_0100", "src_ga4", "success", "2026-11-28", "2026-11-28", 96, 0, "2026-11-29T01:00:00Z");
  job("sync_meta_0150", "src_meta", "success", "2026-11-27", "2026-11-29", 1240, 0, "2026-11-29T01:50:00Z");

  const finding = (id: string, source: string, check: string, severity: string, title: string, evidence: unknown, state: string, assignee: string | null, blocked: string[]) =>
    push("quality_findings", { id, tenant_id: T1, source_id: source, check_type: check, severity, title, evidence: J(evidence), state, assignee_id: assignee, blocked_decision_ids: blocked, policy_version: 2, created_at: "2026-11-27T01:00:00Z" });
  finding("qf_tt_conv_stale", "src_tiktok_conv", "freshness", "P1", "Chuyển đổi TikTok lead form trễ hơn 24 giờ", { last_success: "2026-11-26T22:00:00Z", threshold_hours: 24 }, "assigned", "usr_lan", ["rec_tiktok_scale"]);
  finding("qf_gg_missing_day", "src_google", "completeness", "P2", "Thiếu số liệu chi tiêu ngày 28/11 của Taki Academy · Search", { missing_days: ["2026-11-28"], account: "acc_gg_academy" }, "open", null, []);
  finding("qf_crm_dup", "src_crm", "duplicates", "P3", "2 sự kiện lead trùng event_id đã được bỏ qua", { duplicates: 2, ratio: 0.0066 }, "resolved", "usr_lan", []);
  finding("qf_orders_mapping", "src_orders", "schema", "P2", "ERP đơn hàng chưa ánh xạ trường mã đơn và số tiền", { missing_fields: ["order_id", "amount"] }, "open", null, []);
  push("webhook_receipts", { id: "wh_1", tenant_id: T1, source_id: "src_webhook", event_id: "form_evt_9001", received_at: "2026-11-29T02:40:00Z", duplicate: false, payload_hash: hashPayload({ e: 9001 }) });
  push("webhook_receipts", { id: "wh_2", tenant_id: T1, source_id: "src_webhook", event_id: "form_evt_9001", received_at: "2026-11-29T02:40:05Z", duplicate: true, payload_hash: hashPayload({ e: 9001 }) });

  // ---------- Metric facts ----------
  const snapNov = "snap_2026_11_29_0950";
  const snapOct = "snap_2026_10_31_close";
  push("metric_snapshots", { id: snapOct, tenant_id: T1, source_id: null, published_at: "2026-11-01T01:00:00Z", data_as_of: "2026-11-01T00:00:00Z", completeness: 1, notes: "Chốt tháng 10" });
  push("metric_snapshots", { id: snapNov, tenant_id: T1, source_id: null, published_at: "2026-11-29T02:55:00Z", data_as_of: "2026-11-29T02:55:00Z", completeness: 0.985, notes: "Thiếu 28/11 của Taki Academy · Search; chuyển đổi TikTok lead form trễ" });
  push("metric_snapshots", { id: "demo_snapshot_2211", tenant_id: T1, source_id: null, published_at: "2026-11-29T02:24:00Z", data_as_of: "2026-11-29T02:20:00Z", completeness: 0.985, notes: "Snapshot dùng cho đề xuất ngân sách Meta" });
  push("metric_snapshots", { id: "snap_b_1129", tenant_id: T2, source_id: null, published_at: "2026-11-29T02:40:00Z", data_as_of: "2026-11-29T02:40:00Z", completeness: 1, notes: null });

  const facts: Record<string, unknown>[] = [];
  const fact = (tenant: string, entity_id: string, account_id: string, provider: string, metric_key: string, date: string, value: bigint | number, snapshot: string, attribution = "platform_default") =>
    facts.push({ tenant_id: tenant, entity_id, account_id, provider, metric_key, date, value: typeof value === "bigint" ? value.toString() : String(value), dimensions_key: "", attribution, time_basis: "impression", snapshot_id: snapshot, updated_at: now });

  const weightsFor = (days: string[], trend: number) =>
    days.map((d, i) => {
      const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
      const weekend = dow === 0 || dow === 6 ? 0.85 : 1;
      return (0.75 + trend * (i / Math.max(1, days.length - 1))) * (0.92 + rnd() * 0.16) * weekend;
    });

  const claimsPerCampaign: Record<string, number> = {};
  for (const c of CAMPAIGNS) claimsPerCampaign[c.id] = c.customers + c.platform_extra_claims;

  const genCampaignFacts = (c: CampaignSpec, days: string[], spendTotal: bigint, snapshot: string, leadsDays?: string[]) => {
    const prov = PROVIDER_OF[c.account];
    const limits = FACT_LIMITS[c.id] ?? {};
    const effDays = days.filter((d) => (!limits.last_day || d <= limits.last_day) && !(limits.missing_days ?? []).includes(d));
    const w = weightsFor(effDays, c.id === "cmp_meta_hn_lead" ? 0.9 : 0.4);
    const spend = splitInt(spendTotal, w);
    const impressionsTotal = BigInt(Math.round((Number(spendTotal) / c.cpm) * 1000));
    const impr = splitInt(impressionsTotal, w.map((x) => x * (0.95 + rnd() * 0.1)));
    const clicks = splitInt(BigInt(Math.round(Number(impressionsTotal) * c.ctr)), w);
    const platLeadsTotal = BigInt(Math.round(c.qualified * 2.3));
    const leadDays = leadsDays ?? effDays.filter((d) => !limits.leads_last_day || d <= limits.leads_last_day);
    const platLeads = splitInt(platLeadsTotal, leadDays.map(() => 0.9 + rnd() * 0.2));
    effDays.forEach((d, i) => {
      fact(T1, c.id, c.account, prov, "spend", d, spend[i], snapshot);
      fact(T1, c.id, c.account, prov, "impressions", d, impr[i], snapshot);
      fact(T1, c.id, c.account, prov, "link_clicks", d, clicks[i], snapshot);
    });
    leadDays.forEach((d, i) => fact(T1, c.id, c.account, prov, "platform_leads", d, platLeads[i], snapshot));
    return { effDays, spend, impr, clicks };
  };

  for (const c of CAMPAIGNS) {
    const prov = PROVIDER_OF[c.account];
    const nov = genCampaignFacts(c, NOV_DAYS, c.spend, snapNov);
    // Ad-level facts tháng 11 (tab Mẫu S10), chia từ tổng chiến dịch
    const ads = adIds[c.id];
    const adW = [0.38, 0.27, 0.21, 0.14];
    nov.effDays.forEach((d, i) => {
      const s = splitInt(nov.spend[i], adW);
      const im = splitInt(nov.impr[i], adW.map((x, k) => x * (k === 0 ? 1.1 : 1)));
      const cl = splitInt(nov.clicks[i], adW.map((x, k) => x * (k === 0 ? 1.25 : k === 3 ? 0.7 : 1)));
      ads.forEach((adId, k) => {
        fact(T1, adId, c.account, prov, "spend", d, s[k], snapNov);
        fact(T1, adId, c.account, prov, "impressions", d, im[k], snapNov);
        fact(T1, adId, c.account, prov, "link_clicks", d, cl[k], snapNov);
      });
    });
    // Tháng 10 = 100 triệu tổng (tỷ lệ 100/120 mỗi chiến dịch)
    genCampaignFacts({ ...c, id: c.id }, OCT_DAYS, (c.spend * 100n) / 120n, snapOct, OCT_DAYS);
  }
  // Điều chỉnh làm tròn tháng 10 để tổng đúng 100 triệu
  {
    const octSpend = facts.filter((f) => f.metric_key === "spend" && String(f.date).startsWith("2026-10") && f.tenant_id === T1).reduce((a, f) => a + BigInt(f.value as string), 0n);
    const diff = 100n * M - octSpend;
    const last = facts.find((f) => f.metric_key === "spend" && f.date === "2026-10-31" && f.entity_id === "cmp_meta_hn_lead");
    if (last) last.value = (BigInt(last.value as string) + diff).toString();
  }
  // Giá trị chuyển đổi nền tảng tự nhận (platform view, không phải doanh thu thật)
  for (const c of CAMPAIGNS) {
    const prov = PROVIDER_OF[c.account];
    const total = BigInt(claimsPerCampaign[c.id]) * 6n * M;
    const limits = FACT_LIMITS[c.id] ?? {};
    const days = NOV_DAYS.filter((d) => (!limits.last_day || d <= limits.last_day) && !(limits.missing_days ?? []).includes(d) && (!limits.leads_last_day || d <= limits.leads_last_day));
    const parts = splitInt(total, days.map(() => 0.8 + rnd() * 0.4));
    days.forEach((d, i) => fact(T1, c.id, c.account, prov, "platform_conversion_value", d, parts[i], snapNov));
  }
  // Tenant B facts
  for (const c of bCampaigns) {
    const prov = c.account === "acc_b_meta" ? "meta" : "google";
    const parts = splitInt(c.spend, NOV_DAYS.map(() => 1));
    NOV_DAYS.forEach((d, i) => {
      fact(T2, c.id, c.account, prov, "spend", d, parts[i], "snap_b_1129");
      fact(T2, c.id, c.account, prov, "impressions", d, BigInt(Math.round(Number(parts[i]) / 40)), "snap_b_1129");
      fact(T2, c.id, c.account, prov, "link_clicks", d, BigInt(Math.round(Number(parts[i]) / 4000)), "snap_b_1129");
    });
  }
  t["metric_facts"] = facts;

  // ---------- Leads, customers, orders, attribution ----------
  const leadsDaysFor = (c: CampaignSpec) => {
    const lim = FACT_LIMITS[c.id] ?? {};
    return NOV_DAYS.filter((d) => (!lim.last_day || d <= lim.last_day) && !(lim.missing_days ?? []).includes(d));
  };
  let leadSeq = 0;
  for (const c of CAMPAIGNS) {
    const prov = PROVIDER_OF[c.account];
    const brand = ACCOUNTS.find((a) => a.id === c.account)!.brand;
    const days = leadsDaysFor(c);
    const raw = Math.round(c.qualified * 2.4);
    const qualifiedDays = days.filter((d) => d <= "2026-11-26");
    for (let i = 0; i < raw; i++) {
      leadSeq++;
      const isQ = i < c.qualified;
      const d = isQ ? qualifiedDays[i % qualifiedDays.length] : days[Math.floor(rnd() * days.length)];
      const created = vnTime(d, 8 + Math.floor(rnd() * 12), Math.floor(rnd() * 60));
      const lag = 1 + Math.floor(rnd() * 3);
      const qualifiedAt = isQ ? addDays(created, lag) : null;
      const status = isQ ? "qualified" : rnd() < 0.5 ? "contacted" : rnd() < 0.5 ? "raw" : "disqualified";
      const id = `lead_${String(leadSeq).padStart(5, "0")}`;
      push("leads", { id, tenant_id: T1, crm_id: `CRM-L${100000 + leadSeq}`, source_event_id: `evt_${prov}_${leadSeq}`, brand_id: brand, channel: prov, campaign_entity_id: c.id, status, qualified_at: qualifiedAt, qualification_reason: isQ ? "Đúng chân dung chủ doanh nghiệp, có nhu cầu trong 30 ngày" : status === "disqualified" ? "Sinh viên / ngoài chân dung" : null, source_metadata: J({ form: prov === "google" ? "landing" : "lead_form" }), created_at: created, updated_at: qualifiedAt ?? created });
      if (isQ) push("lead_status_history", { id: `lsh_${leadSeq}`, tenant_id: T1, lead_id: id, from_status: "raw", to_status: "qualified", changed_at: qualifiedAt, changed_by: lag === 3 ? "usr_nam" : "sales_team" });
    }
  }

  let ordSeq = 0;
  const orderDays = NOV_DAYS.filter((d) => d >= "2026-11-03");
  const pushOrder = (opts: { tenant: string; product: string; brand: string; price: bigint; date: string; campaign: string | null; channel: string | null; isNew: boolean; refunded?: { at: string }; month: "nov" | "oct" }) => {
    ordSeq++;
    const id = `ord_${String(ordSeq).padStart(4, "0")}`;
    const custId = `cus_${String(ordSeq).padStart(4, "0")}`;
    const at = vnTime(opts.date, 9 + (ordSeq % 9), (ordSeq * 7) % 60);
    push("customers", { id: custId, tenant_id: opts.tenant, crm_id: `CRM-C${50000 + ordSeq}`, first_valid_order_at: opts.isNew ? at : null, identity_ref: `pii_${custId}`, created_at: at });
    push("customer_pii", { id: `pii_${custId}`, tenant_id: opts.tenant, name: `Khách minh hoạ ${ordSeq}`, email: `khach${ordSeq}@example.com`, phone: `0900000${String(ordSeq).padStart(3, "0")}`, consent: J({ marketing: ordSeq % 3 !== 0, measurement: true }) });
    const refunded = opts.refunded ? opts.price : 0n;
    push("orders", { id, tenant_id: opts.tenant, source: "crm", external_id: `SO-${opts.month === "nov" ? "2611" : "2610"}-${String(ordSeq).padStart(4, "0")}`, customer_id: custId, product_id: opts.product, brand_id: opts.brand, gross_minor: opts.price, discount_minor: 0n, refunded_minor: refunded, net_minor: opts.price - refunded, currency: "VND", state: opts.refunded ? "refunded" : "paid", ordered_at: at, refunded_at: opts.refunded?.at ?? null, is_new_customer: opts.isNew, created_at: at });
    if (opts.campaign && opts.channel) {
      push("touchpoints", { id: `tp_${id}`, tenant_id: opts.tenant, order_id: id, channel: opts.channel, campaign_entity_id: opts.campaign, occurred_at: addDays(at, -3), platform_claimed: true });
      push("attribution_assignments", { id: `aa_${id}`, tenant_id: opts.tenant, order_id: id, touchpoint_id: `tp_${id}`, channel: opts.channel, campaign_entity_id: opts.campaign, model_version: "internal_v1", weight: "1", amount_minor: opts.price - refunded, confidence: "0.8", created_at: at });
      push("platform_conversion_claims", { id: `pcc_${id}`, tenant_id: opts.tenant, provider: opts.channel, order_external_id: `SO-${opts.month === "nov" ? "2611" : "2610"}-${String(ordSeq).padStart(4, "0")}`, value_minor: opts.price, currency: "VND", attribution_window: opts.channel === "google" ? "30 ngày click" : "7 ngày click / 1 ngày xem", claimed_at: at });
    }
    return id;
  };
  // Tháng 11: 100 đơn hợp lệ, mỗi đơn 6 triệu
  let k = 0;
  const novOrderIdsByChannel: Record<string, string[]> = { meta: [], tiktok: [], google: [] };
  // Ngày chốt đơn phân bố theo xu hướng tăng dần trong tháng (đơn đến sau lead vài ngày)
  const orderWeights = orderDays.map((d, i) => (0.55 + 0.9 * (i / (orderDays.length - 1))) * ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) ? 0.7 : 1));
  const wSum = orderWeights.reduce((a, b) => a + b, 0);
  const pickOrderDay = () => {
    let r = rnd() * wSum;
    for (let i = 0; i < orderDays.length; i++) {
      r -= orderWeights[i];
      if (r <= 0) return orderDays[i];
    }
    return orderDays[orderDays.length - 1];
  };
  for (const c of CAMPAIGNS) {
    for (let i = 0; i < c.customers; i++) {
      const id = pushOrder({ tenant: T1, product: "prd_abs", brand: "brand_abs", price: 6n * M, date: pickOrderDay(), campaign: c.id, channel: PROVIDER_OF[c.account], isNew: true, month: "nov" });
      novOrderIdsByChannel[PROVIDER_OF[c.account]].push(id);
      k++;
    }
  }
  // Refund đến muộn: đơn 04/11 hoàn ngày 27/11, net 0, không tính khách mới
  pushOrder({ tenant: T1, product: "prd_abs", brand: "brand_abs", price: 6n * M, date: "2026-11-04", campaign: "cmp_meta_hn_lead", channel: "meta", isNew: false, refunded: { at: "2026-11-27T04:00:00Z" }, month: "nov" });
  // Nền tảng tự nhận thêm đơn đã gán kênh khác (một đơn hai nền tảng cùng nhận)
  const extraClaim = (provider: string, fromChannel: string, idx: number, window: string) => {
    const orderId = novOrderIdsByChannel[fromChannel][idx];
    const ord = t["orders"].find((o) => o.id === orderId)!;
    push("platform_conversion_claims", { id: `pcc_extra_${provider}_${orderId}`, tenant_id: T1, provider, order_external_id: ord.external_id, value_minor: 6n * M, currency: "VND", attribution_window: window, claimed_at: ord.ordered_at });
    push("touchpoints", { id: `tp_extra_${provider}_${orderId}`, tenant_id: T1, order_id: orderId, channel: provider, campaign_entity_id: null, occurred_at: addDays(String(ord.ordered_at), -5), platform_claimed: true });
  };
  for (let i = 0; i < 7; i++) extraClaim("meta", i < 4 ? "google" : "tiktok", i, "7 ngày click / 1 ngày xem");
  for (let i = 0; i < 5; i++) extraClaim("tiktok", "meta", i, "7 ngày click / 1 ngày xem");
  for (let i = 0; i < 3; i++) extraClaim("google", "meta", i + 10, "30 ngày click");
  // Bản ghi chưa khớp (không tính vào doanh thu thuần)
  push("unmatched_records", { id: "um_1", tenant_id: T1, record_type: "payment", source: "bank", external_ref: "VCB-TT-88213", amount_minor: 6n * M, currency: "VND", reason: "Chuyển khoản không ghi mã đơn, chưa khớp khách hàng", state: "open", occurred_at: "2026-11-27T07:12:00Z", resolution: null });
  push("unmatched_records", { id: "um_2", tenant_id: T1, record_type: "payment", source: "bank", external_ref: "VCB-TT-88407", amount_minor: 6n * M, currency: "VND", reason: "Tên người chuyển khác tên khách trong CRM", state: "open", occurred_at: "2026-11-28T03:40:00Z", resolution: null });
  push("unmatched_records", { id: "um_3", tenant_id: T1, record_type: "lead", source: "webhook", external_ref: "form_evt_8871", amount_minor: 0n, currency: "VND", reason: "Lead form không có UTM, không xác định chiến dịch", state: "open", occurred_at: "2026-11-28T09:15:00Z", resolution: null });
  // Tháng 10: 70 đơn ABS 6 triệu + 15 đơn khoá marketing 4 triệu = 480 triệu, 85 khách
  const octDays = OCT_DAYS.filter((d) => d >= "2026-10-02");
  let ko = 0;
  for (const c of CAMPAIGNS.filter((c) => c.customers > 0)) {
    const n = Math.round((c.customers * 70) / 100);
    for (let i = 0; i < n; i++) {
      pushOrder({ tenant: T1, product: "prd_abs", brand: "brand_abs", price: 6n * M, date: octDays[(ko * 5) % octDays.length], campaign: c.id, channel: PROVIDER_OF[c.account], isNew: true, month: "oct" });
      ko++;
    }
  }
  while (t["orders"].filter((o) => String(o.external_id).startsWith("SO-2610") && o.product_id === "prd_abs").length < 70) {
    pushOrder({ tenant: T1, product: "prd_abs", brand: "brand_abs", price: 6n * M, date: octDays[(ko * 5) % octDays.length], campaign: "cmp_meta_hn_lead", channel: "meta", isNew: true, month: "oct" });
    ko++;
  }
  for (let i = 0; i < 15; i++) pushOrder({ tenant: T1, product: "prd_mkt", brand: "brand_academy", price: 4n * M, date: octDays[(i * 2) % octDays.length], campaign: "cmp_gg_acad_search", channel: "google", isNew: true, month: "oct" });
  // Tenant B: 20 đơn 2 triệu
  for (let i = 0; i < 20; i++) pushOrder({ tenant: T2, product: "prd_b1", brand: "brand_b1", price: 2n * M, date: orderDays[i % orderDays.length], campaign: i < 14 ? "cmp_b_meta_1" : "cmp_b_gg_1", channel: i < 14 ? "meta" : "google", isNew: true, month: "nov" });

  // ---------- Goals ----------
  const novAssumptions = { revenue_target_minor: "720000000", budget_ceiling_minor: "144000000", aov_minor: "6000000", close_rate: 0.1, contribution_margin: 0.4, retained_contribution_per_customer_minor: "1200000", conversion_lag_days: 7, currency: "VND" };
  const novDecomp = { required_new_customers: 120, required_qualified_leads: 1200, cost_per_qualified_lead_ceiling_minor: "120000", cost_per_customer_budget_minor: "1200000", cpa_ceiling_minor: "1200000", qualified_lead_cost_ceiling_from_cpa_minor: "120000", expected_contribution_before_ads_minor: "288000000", expected_contribution_after_ads_minor: "144000000" };
  push("goal_plans", { id: "gp_2026_10", tenant_id: T1, name: "Kế hoạch tháng 10/2026", scope_brand_id: null, period_start: "2026-10-01", period_end: "2026-10-31", state: "closed", plan_version: 1, approved_version: 1, owner_id: "usr_khanh", approved_by: "usr_hanh", assumptions: J({ ...novAssumptions, revenue_target_minor: "600000000", budget_ceiling_minor: "120000000" }), decomposition: J({ required_new_customers: 100, required_qualified_leads: 1000 }), feasibility: J({ feasible: true, issues: [] }), natural_input: null, effective_from: "2026-10-01T00:00:00Z", created_at: "2026-09-25T02:00:00Z" });
  push("goal_plans", { id: "gp_2026_11", tenant_id: T1, name: "Kế hoạch tháng 11/2026", scope_brand_id: null, period_start: "2026-11-01", period_end: "2026-11-30", state: "active", plan_version: 2, approved_version: 2, owner_id: "usr_khanh", approved_by: "usr_hanh", assumptions: J(novAssumptions), decomposition: J(novDecomp), feasibility: J({ feasible: true, issues: [] }), natural_input: "Tháng 11 doanh thu 720 triệu, 120 khách mới, ngân sách 144 triệu", effective_from: "2026-10-30T17:00:00Z", supersedes_id: null, created_at: "2026-10-28T02:00:00Z" });
  push("goal_plans", { id: "gp_2026_12_draft", tenant_id: T1, name: "Kế hoạch tháng 12/2026 (nháp)", scope_brand_id: null, period_start: "2026-12-01", period_end: "2026-12-31", state: "draft", plan_version: 1, approved_version: null, owner_id: "usr_khanh", approved_by: null, assumptions: J({ ...novAssumptions, revenue_target_minor: "1200000000", budget_ceiling_minor: "300000000", retained_contribution_per_customer_minor: "2000000" }), decomposition: J({ required_new_customers: 200, required_qualified_leads: 2000, cpa_ceiling_minor: "400000" }), feasibility: J({ feasible: false, issues: [{ code: "BUDGET_PER_CUSTOMER_ABOVE_CPA_CEILING", severity: "warning", message_vi: "Ngân sách chia theo khách mới cao hơn CPA trần" }, { code: "NEGATIVE_CONTRIBUTION_AFTER_ADS", severity: "error", message_vi: "Đóng góp sau ads dự kiến âm" }] }), natural_input: "Tháng 12 doanh thu 1,2 tỷ, ngân sách 300 triệu", created_at: "2026-11-27T02:00:00Z" });
  const gm = (id: string, plan: string, key: string, target: string, unit: string, basis: string, priority: number, source: string | null, floor: string | null = null, ceiling: string | null = null) =>
    push("goal_metrics", { id, tenant_id: T1, plan_id: plan, metric_key: key, target, unit, floor_value: floor, ceiling_value: ceiling, source_id: source, basis, priority, tolerance: "0.05", owner_id: "usr_khanh", created_at: "2026-10-28T02:00:00Z" });
  gm("gm_nov_budget", "gp_2026_11", "spend", "144000000", "money", "platform", 1, "src_meta", null, "144000000");
  gm("gm_nov_revenue", "gp_2026_11", "revenue_net", "720000000", "money", "business", 2, "src_crm");
  gm("gm_nov_customers", "gp_2026_11", "new_customers", "120", "count", "business", 3, "src_crm");
  gm("gm_nov_ql", "gp_2026_11", "qualified_leads", "1200", "count", "business", 4, "src_crm");
  gm("gm_nov_cpql", "gp_2026_11", "cost_per_qualified_lead", "120000", "money", "internal", 5, "src_crm", null, "120000");
  gm("gm_nov_contrib", "gp_2026_11", "contribution_after_ads", "144000000", "money", "internal", 6, "src_crm", "0");
  gm("gm_dec_revenue", "gp_2026_12_draft", "revenue_net", "1200000000", "money", "business", 2, null);
  push("goal_plans", { id: "gp_b_11", tenant_id: T2, name: "Kế hoạch B tháng 11", scope_brand_id: null, period_start: "2026-11-01", period_end: "2026-11-30", state: "active", plan_version: 1, approved_version: 1, owner_id: "usr_thanh", approved_by: "usr_thanh", assumptions: J({ revenue_target_minor: "50000000", budget_ceiling_minor: "18000000", aov_minor: "2000000", close_rate: 0.2, contribution_margin: 0.4, conversion_lag_days: 3, currency: "VND" }), decomposition: J({ required_new_customers: 25 }), feasibility: J({ feasible: true, issues: [] }), effective_from: "2026-11-01T00:00:00Z", created_at: "2026-10-28T02:00:00Z" });

  // ---------- Policies, rules ----------
  const policyLimits = { max_daily_budget_minor: "5000000", max_delta_pct: 0.3, max_cumulative_delta_pct: 0.5, cooldown_hours: 24, quiet_hours: { start: 23, end: 6 }, requires_approval: true, currency: "VND" };
  push("automation_policies", { id: "pol_v3", tenant_id: T1, name: "Chính sách tự động v3", policy_version: 3, autonomy: "recommend", scope: J({ account_ids: ["acc_meta_hn", "acc_gg_search"] }), allowed_actions: ["UPDATE_DAILY_BUDGET"], limits: J({ ...policyLimits, max_delta_pct: 0.2 }), state: "retired", created_by: "usr_minhanh", approved_by: "usr_khanh", approved_at: "2026-10-01T02:00:00Z", created_at: "2026-09-28T02:00:00Z" });
  push("automation_policies", { id: "pol_v4", tenant_id: T1, name: "Chính sách tự động v4", policy_version: 4, autonomy: "bounded", scope: J({ account_ids: ["acc_meta_hn", "acc_meta_hcm", "acc_gg_search"] }), allowed_actions: ["UPDATE_DAILY_BUDGET", "PAUSE_ENTITY"], limits: J(policyLimits), state: "active", created_by: "usr_minhanh", approved_by: "usr_khanh", approved_at: "2026-11-10T02:00:00Z", created_at: "2026-11-08T02:00:00Z" });
  push("automation_policies", { id: "pol_v5_draft", tenant_id: T1, name: "Chính sách v5 (nháp điều phối danh mục)", policy_version: 5, autonomy: "portfolio", scope: J({ account_ids: ["acc_meta_hn", "acc_meta_hcm", "acc_gg_search", "acc_tt_main"] }), allowed_actions: ["UPDATE_DAILY_BUDGET", "PAUSE_ENTITY", "REALLOCATE_BUDGET"], limits: J({ ...policyLimits, max_daily_budget_minor: "6000000" }), state: "shadow", created_by: "usr_minhanh", approved_by: null, approved_at: null, created_at: "2026-11-26T02:00:00Z" });
  const rule = (id: string, name: string, conditions: unknown, action: unknown, targets: string[], mode: string, blocked: string | null, created: string) =>
    push("automation_rules", { id, tenant_id: T1, policy_id: "pol_v4", name, condition_dsl: J(conditions), action_template: J(action), targets, cooldown_hours: 24, mode, blocked_reason: blocked, last_evaluated_at: addHours(now, -1), created_by: "usr_minhanh", created_at: created });
  rule("rule_scale_meta", "Tăng ngân sách khi chi phí lead đạt dưới trần", { conditions: [{ type: "metric", metric: "cost_per_qualified_lead", op: "lt", value: "120000", currency: "VND", window_days: 7 }, { type: "data_fresh", max_age_hours: 6 }, { type: "min_observations", metric: "qualified_leads", min: 30 }, { type: "conversion_mature", min_age_days: 3 }, { type: "not_experiment_locked" }], currency: "VND" }, { kind: "UPDATE_DAILY_BUDGET", change_pct: 0.1 }, ["cmp_meta_hn_lead"], "canary", null, "2026-11-10T03:00:00Z");
  rule("rule_cut_tiktok", "Giảm ngân sách khi chi phí lead đạt vượt trần 30%", { conditions: [{ type: "metric", metric: "cost_per_qualified_lead", op: "gt", value: "156000", currency: "VND", window_days: 7 }, { type: "data_fresh", max_age_hours: 12 }, { type: "min_observations", metric: "qualified_leads", min: 20 }], currency: "VND" }, { kind: "UPDATE_DAILY_BUDGET", change_pct: -0.15 }, ["cmp_tt_main_offer", "cmp_tt_lead_form"], "shadow", null, "2026-11-20T03:00:00Z");
  rule("rule_tiktok_scale_creative", "Nhân rộng mẫu TikTok có CTR cao", { conditions: [{ type: "metric", metric: "ctr_link", op: "gt", value: 0.012, window_days: 3 }, { type: "data_fresh", max_age_hours: 12 }, { type: "conversion_mature", min_age_days: 3 }], currency: "VND" }, { kind: "SCALE_CREATIVE", change_pct: 0.1 }, ["cmp_tt_lead_form"], "blocked", "Nguồn chuyển đổi TikTok lead form trễ hơn 24 giờ", "2026-11-22T03:00:00Z");
  rule("rule_pause_fatigue", "Tạm dừng mẫu khi tần suất cao", { conditions: [{ type: "metric", metric: "frequency", op: "gt", value: 4, window_days: 7 }, { type: "data_fresh", max_age_hours: 6 }], currency: "VND" }, { kind: "PAUSE_ENTITY" }, ["cmp_meta_hcm_lead"], "disabled", null, "2026-11-01T03:00:00Z");
  const run = (id: string, rule_id: string, target: string, mode: string, result: string, reasons: string[], at: string, plan: string | null = null) =>
    push("rule_runs", { id, tenant_id: T1, rule_id, target_id: target, mode, result, reasons: J(reasons), action_plan_id: plan, emergency_generation: 1, occurred_at: at });
  run("rr_1", "rule_scale_meta", "cmp_meta_hn_lead", "canary", "acted", ["Chi phí lead đạt < 120.000", "Dữ liệu mới 2 giờ", "60 lead đạt trong 7 ngày"], "2026-11-22T02:55:00Z", "ap_hist_001");
  run("rr_2", "rule_scale_meta", "cmp_meta_hn_lead", "canary", "not_triggered", ["Còn trong cooldown 24 giờ"], "2026-11-23T02:55:00Z");
  run("rr_3", "rule_cut_tiktok", "cmp_tt_lead_form", "shadow", "would_act", ["Chi phí lead đạt > 156.000"], "2026-11-28T02:00:00Z");
  run("rr_4", "rule_tiktok_scale_creative", "cmp_tt_lead_form", "blocked", "blocked", ["Dữ liệu cũ hơn 12 giờ"], "2026-11-29T02:00:00Z");
  run("rr_5", "rule_cut_tiktok", "cmp_tt_main_offer", "shadow", "not_triggered", ["Chi phí lead đạt > 156.000 không thoả"], "2026-11-29T02:00:00Z");

  // ---------- Recommendations ----------
  const rec = (r: Record<string, unknown>) => {
    const payload = { kind: r.kind, target_id: r.target_id, before: r.before, after: r.after, expected_config_version: r.expected_config_version, evidence_snapshot_id: r.evidence_snapshot_id, policy_version: r.policy_version };
    push("recommendations", { ...r, before_json: J(r.before), after_json: J(r.after), payload_hash: hashPayload(payload), before: undefined, after: undefined, evidence: J(r.evidence), expected_outcome: J(r.expected_outcome ?? {}), confidence: J(r.confidence ?? {}), fingerprint: `${r.kind}:${r.target_id}` });
  };
  rec({ id: "rec_meta_budget", tenant_id: T1, kind: "UPDATE_DAILY_BUDGET", title: "Tăng ngân sách ABS HN Lead lên 2,2 triệu/ngày", target_id: "cmp_meta_hn_lead", account_id: "acc_meta_hn", provider: "meta", priority: "high", before: { daily_budget_minor: "2000000", currency: "VND" }, after: { daily_budget_minor: "2200000", currency: "VND" }, expected_config_version: 17, evidence_snapshot_id: "demo_snapshot_2211", evidence: { metrics: [{ key: "cost_per_qualified_lead", value_minor: "108333", window: "29 ngày", source: "CRM + Meta", note: "Dưới trần 120.000" }, { key: "roas_platform", value: 3.6, window: "7 ngày", source: "Meta tự ghi nhận" }, { key: "qualified_leads_7d", value: 64, source: "CRM" }], data_checks: [{ label: "Dữ liệu đủ mới (cập nhật 29/11/2026 09:20)", ok: true }, { label: "Số liệu ổn định ≥ 7 ngày liên tục", ok: true }, { label: "Không có cảnh báo bất thường trên chiến dịch", ok: true }, { label: "Đáp ứng điều kiện chính sách v4", ok: true }], hypotheses: ["Còn dư địa tăng ngân sách vì chi phí lead đạt dưới trần", "Theo dõi CPA và chuyển đổi 72 giờ sau điều chỉnh"] }, policy_version: 4, risk_level: "low", estimated_budget_delta_minor: 200_000n, currency: "VND", expected_outcome: { qualified_leads_per_day: { low: 0, high: 2 }, note: "Khoảng dự báo, chưa xác nhận" }, confidence: { basis: "Cỡ mẫu 240 lead đạt trong kỳ, 7 ngày ổn định", level: "trung bình" }, reason: "Chi phí lead đạt dưới ngưỡng kế hoạch trong kỳ dữ liệu đã trưởng thành", evaluation_after_hours: 72, depends_on_sources: ["src_meta", "src_crm"], blocked_reason: null, state: "awaiting_approval", created_by: "agent:meta_platform", expires_at: "2026-11-30T03:00:00Z", created_at: "2026-11-29T03:24:00Z" });
  rec({ id: "rec_tiktok_scale", tenant_id: T1, kind: "SCALE_CREATIVE", title: "Nhân rộng mẫu thắng trên TikTok Lead form", target_id: "cmp_tt_lead_form", account_id: "acc_tt_lead", provider: "tiktok", priority: "medium", before: { daily_budget_minor: "300000", currency: "VND" }, after: { daily_budget_minor: "330000", currency: "VND" }, expected_config_version: 7, evidence_snapshot_id: snapNov, evidence: { metrics: [{ key: "ctr_link", value: 0.0125, window: "3 ngày", source: "TikTok" }], data_checks: [{ label: "Nguồn chuyển đổi TikTok lead form cập nhật trong 24 giờ", ok: false }] }, policy_version: 4, risk_level: "medium", estimated_budget_delta_minor: 30_000n, currency: "VND", reason: "CTR mẫu Ưu đãi tháng 11 cao hơn trung bình nhưng chuyển đổi chưa về đủ", evaluation_after_hours: 72, depends_on_sources: ["src_tiktok_conv"], blocked_reason: "Nguồn chuyển đổi TikTok trễ hơn 24 giờ: chặn quyết định phụ thuộc nguồn này", state: "blocked", created_by: "agent:tiktok_platform", expires_at: "2026-11-30T03:00:00Z", created_at: "2026-11-29T02:30:00Z" });
  rec({ id: "rec_google_keywords", tenant_id: T1, kind: "PAUSE_KEYWORDS", title: "Tạm dừng 5 từ khoá Google hiệu suất thấp", target_id: "cmp_gg_search_generic", account_id: "acc_gg_search", provider: "google", priority: "medium", before: { keywords: ["kw_5", "kw_6", "kw_7", "kw_8", "kw_9"].map((id) => ({ id, status: "active" })) }, after: { keywords: ["kw_5", "kw_6", "kw_7", "kw_8", "kw_9"].map((id) => ({ id, status: "paused" })) }, expected_config_version: 8, evidence_snapshot_id: snapNov, evidence: { metrics: [{ key: "spend", value_minor: "5800000", window: "29 ngày", source: "Google", note: "5 từ khoá: 5,8 triệu, 4 lead đạt" }, { key: "cost_per_qualified_lead", value_minor: "1450000", source: "CRM + Google" }], data_checks: [{ label: "Dữ liệu Google Search đủ mới", ok: true }, { label: "Từ khoá do Target CPA của Google điều khiển: cần xác nhận không can thiệp tín hiệu bidding", ok: true }] }, policy_version: 4, risk_level: "low", estimated_budget_delta_minor: 0n, currency: "VND", expected_outcome: { savings_minor_month: { low: "4000000", high: "6000000" } }, reason: "5 từ khoá chi 5,8 triệu trong kỳ nhưng chỉ có 4 lead đạt", evaluation_after_hours: 168, depends_on_sources: ["src_google", "src_crm"], state: "awaiting_approval", created_by: "usr_hoang", expires_at: "2026-12-02T03:00:00Z", created_at: "2026-11-28T09:00:00Z" });
  rec({ id: "rec_meta_rmk", tenant_id: T1, kind: "UPDATE_DAILY_BUDGET", title: "Tăng ngân sách Remarketing toàn quốc", target_id: "cmp_meta_rmk_all", account_id: "acc_meta_rmk", provider: "meta", priority: "low", before: { daily_budget_minor: "300000", currency: "VND" }, after: { daily_budget_minor: "330000", currency: "VND" }, expected_config_version: 4, evidence_snapshot_id: snapNov, evidence: { metrics: [], data_checks: [{ label: "Tài khoản có quyền ghi", ok: false }] }, policy_version: 4, risk_level: "low", estimated_budget_delta_minor: 30_000n, currency: "VND", reason: "Tệp remarketing còn tần suất thấp", evaluation_after_hours: 72, depends_on_sources: ["src_meta"], blocked_reason: "Tài khoản chỉ đọc: thiếu capability update_budget (requires_access)", state: "blocked", created_by: "agent:meta_platform", expires_at: "2026-11-30T03:00:00Z", created_at: "2026-11-29T01:00:00Z" });
  rec({ id: "rec_hcm_pause_ad", tenant_id: T1, kind: "PAUSE_ENTITY", title: "Tạm dừng mẫu 'Ưu đãi tháng 11' ở ABS HCM Lead do tần suất cao", target_id: "cmp_meta_hcm_lead_set2_ad1", account_id: "acc_meta_hcm", provider: "meta", priority: "low", before: { status: "active" }, after: { status: "paused" }, expected_config_version: 1, evidence_snapshot_id: snapNov, evidence: { metrics: [{ key: "frequency", value: 4.6, window: "7 ngày", source: "Meta" }, { key: "ctr_link", value: 0.006, window: "7 ngày", source: "Meta" }], data_checks: [{ label: "Dữ liệu đủ mới", ok: true }] }, policy_version: 4, risk_level: "low", estimated_budget_delta_minor: 0n, currency: "VND", reason: "Tần suất 4,6 và CTR giảm 40% trong 7 ngày", evaluation_after_hours: 72, depends_on_sources: ["src_meta"], state: "awaiting_approval", created_by: "agent:meta_platform", expires_at: "2026-11-30T12:00:00Z", created_at: "2026-11-29T00:40:00Z" });
  rec({ id: "rec_old_expired", tenant_id: T1, kind: "UPDATE_DAILY_BUDGET", title: "Tăng ngân sách Search thương hiệu ABS", target_id: "cmp_gg_search_brand", account_id: "acc_gg_search", provider: "google", priority: "low", before: { daily_budget_minor: "200000", currency: "VND" }, after: { daily_budget_minor: "220000", currency: "VND" }, expected_config_version: 9, evidence_snapshot_id: snapNov, evidence: {}, policy_version: 4, risk_level: "low", estimated_budget_delta_minor: 20_000n, currency: "VND", reason: "Tỷ lệ hiển thị bị mất do ngân sách", evaluation_after_hours: 72, depends_on_sources: ["src_google"], state: "expired", created_by: "agent:google_platform", expires_at: "2026-11-25T03:00:00Z", created_at: "2026-11-24T03:00:00Z" });
  rec({ id: "rec_hist_verified", tenant_id: T1, kind: "UPDATE_DAILY_BUDGET", title: "Tăng ngân sách ABS HCM Lead lên 600.000đ/ngày", target_id: "cmp_meta_hcm_lead", account_id: "acc_meta_hcm", provider: "meta", priority: "medium", before: { daily_budget_minor: "500000", currency: "VND" }, after: { daily_budget_minor: "600000", currency: "VND" }, expected_config_version: 8, evidence_snapshot_id: "snap_2026_11_20", evidence: { metrics: [{ key: "cost_per_qualified_lead", value_minor: "104000", source: "CRM + Meta" }] }, policy_version: 4, risk_level: "low", estimated_budget_delta_minor: 100_000n, currency: "VND", reason: "Chi phí lead đạt dưới trần 7 ngày liên tục", evaluation_after_hours: 72, depends_on_sources: ["src_meta", "src_crm"], state: "verified", created_by: "usr_hoang", expires_at: "2026-11-21T03:00:00Z", created_at: "2026-11-20T02:00:00Z" });
  rec({ id: "rec_rejected", tenant_id: T1, kind: "UPDATE_DAILY_BUDGET", title: "Tăng mạnh ngân sách TikTok Hook +50%", target_id: "cmp_tt_main_hook", account_id: "acc_tt_main", provider: "tiktok", priority: "medium", before: { daily_budget_minor: "400000", currency: "VND" }, after: { daily_budget_minor: "600000", currency: "VND" }, expected_config_version: 5, evidence_snapshot_id: snapNov, evidence: {}, policy_version: 4, risk_level: "high", estimated_budget_delta_minor: 200_000n, currency: "VND", reason: "CTR cao 3 ngày", evaluation_after_hours: 72, depends_on_sources: ["src_tiktok"], state: "rejected", created_by: "agent:tiktok_platform", expires_at: "2026-11-27T03:00:00Z", created_at: "2026-11-26T03:00:00Z" });
  push("approvals", { id: "apv_hist_verified", tenant_id: T1, proposal_type: "recommendation", proposal_id: "rec_hist_verified", payload_hash: t["recommendations"].find((r) => r.id === "rec_hist_verified")!.payload_hash, actor_id: "usr_minhanh", decision: "approve", reason: "Đủ dữ liệu, trong hạn mức v4", expires_at: "2026-11-21T03:00:00Z", revoked: false, created_at: "2026-11-20T03:00:00Z" });
  push("approvals", { id: "apv_rejected", tenant_id: T1, proposal_type: "recommendation", proposal_id: "rec_rejected", payload_hash: t["recommendations"].find((r) => r.id === "rec_rejected")!.payload_hash, actor_id: "usr_minhanh", decision: "reject", reason: "Mức tăng 50% vượt chính sách và chiến dịch đang trong thử nghiệm", expires_at: "2026-11-27T03:00:00Z", revoked: false, created_at: "2026-11-26T05:00:00Z" });

  // ---------- Emergency, action plans, operations ----------
  push("emergency_state", { tenant_id: T1, automation_frozen: false, generation: 1, frozen_by: null, frozen_at: null, reason: null, updated_at: "2026-11-01T00:00:00Z" });
  push("emergency_state", { tenant_id: T2, automation_frozen: false, generation: 1, frozen_by: null, frozen_at: null, reason: null, updated_at: "2026-11-01T00:00:00Z" });
  const plan = (id: string, r: Record<string, unknown>) => push("action_plans", { id, tenant_id: T1, emergency_generation: 1, saga: false, summary: J({}), ...r, request_hash: hashPayload({ id }), correlation_id: r.correlation_id ?? `corr_${id}` });
  const op = (id: string, planId: string, seq: number, r: Record<string, unknown>) => push("action_operations", { id, tenant_id: T1, plan_id: planId, seq, request_hash: hashPayload({ id }), attempts: 1, reconcile_attempts: 0, fencing_token: 1, ...r, before_json: J(r.before_json), desired_json: J(r.desired_json) });
  plan("ap_hist_verified", { proposal_id: "rec_hist_verified", kind: "UPDATE_DAILY_BUDGET", title: "Tăng ngân sách ABS HCM Lead lên 600.000đ/ngày", actor_id: "usr_minhanh", actor_kind: "human", policy_id: "pol_v4", policy_version: 4, idempotency_key: "idem_hist_verified", approval_id: "apv_hist_verified", state: "verified", correlation_id: "corr_rec_hist_verified", created_at: "2026-11-20T03:00:05Z", updated_at: "2026-11-20T03:31:00Z" });
  op("op_hist_verified", "ap_hist_verified", 1, { target_id: "cmp_meta_hcm_lead", account_id: "acc_meta_hcm", provider: "meta", op_kind: "UPDATE_DAILY_BUDGET", before_json: { daily_budget_minor: "500000" }, desired_json: { daily_budget_minor: "600000" }, expected_config_version: 8, provider_receipt: "demo-rcpt-meta-1120", provider_request_id: "demo-req-1120", state: "VERIFIED", submitted_at: "2026-11-20T03:30:00Z", verified_at: "2026-11-20T03:31:00Z", created_at: "2026-11-20T03:00:05Z", updated_at: "2026-11-20T03:31:00Z" });
  plan("ap_hist_001", { proposal_id: null, kind: "UPDATE_DAILY_BUDGET", title: "Quy tắc tăng ngân sách ABS HN Lead lên 2 triệu/ngày", actor_id: "rule:rule_scale_meta", actor_kind: "rule", policy_id: "pol_v4", policy_version: 4, idempotency_key: "idem_rule_scale_meta_1122", approval_id: null, state: "verified", created_at: "2026-11-22T02:55:00Z", updated_at: "2026-11-22T03:00:00Z" });
  op("op_hist_001", "ap_hist_001", 1, { target_id: "cmp_meta_hn_lead", account_id: "acc_meta_hn", provider: "meta", op_kind: "UPDATE_DAILY_BUDGET", before_json: { daily_budget_minor: "1800000" }, desired_json: { daily_budget_minor: "2000000" }, expected_config_version: 16, provider_receipt: "demo-rcpt-meta-1122", provider_request_id: "demo-req-1122", state: "VERIFIED", submitted_at: "2026-11-22T02:58:00Z", verified_at: "2026-11-22T03:00:00Z", created_at: "2026-11-22T02:55:00Z", updated_at: "2026-11-22T03:00:00Z" });
  // Timeout nhưng nền tảng đã áp dụng: worker sẽ đối soát và xác minh khi khởi động
  plan("ap_timeout_applied", { proposal_id: null, kind: "UPDATE_DAILY_BUDGET", title: "Tăng ngân sách Search thương hiệu ABS lên 250.000đ/ngày", actor_id: "usr_hoang", actor_kind: "human", policy_id: "pol_v4", policy_version: 4, idempotency_key: "idem_gg_brand_1129", approval_id: null, state: "reconciling", created_at: "2026-11-29T02:40:00Z", updated_at: "2026-11-29T02:41:00Z" });
  op("op_timeout_applied", "ap_timeout_applied", 1, { target_id: "cmp_gg_search_brand", account_id: "acc_gg_search", provider: "google", op_kind: "UPDATE_DAILY_BUDGET", before_json: { daily_budget_minor: "220000" }, desired_json: { daily_budget_minor: "250000" }, expected_config_version: 10, provider_receipt: null, provider_request_id: "demo-req-1129-gg", state: "UNKNOWN", error_code: "PROVIDER_OUTCOME_UNKNOWN", error_message: "Hết thời gian chờ phản hồi sau khi gửi lệnh", next_attempt_at: "2026-11-29T02:42:00Z", submitted_at: "2026-11-29T02:40:30Z", created_at: "2026-11-29T02:40:00Z", updated_at: "2026-11-29T02:41:00Z" });
  // Batch thành công một phần: tạm dừng 3 mẫu
  plan("ap_batch_partial", { proposal_id: null, kind: "PAUSE_ENTITY", title: "Tạm dừng 3 mẫu tần suất cao ở ABS HCM Lead", actor_id: "usr_hoang", actor_kind: "human", policy_id: "pol_v4", policy_version: 4, idempotency_key: "idem_batch_pause_1128", approval_id: null, state: "partial", summary: J({ verified: 2, failed: 1 }), created_at: "2026-11-28T08:00:00Z", updated_at: "2026-11-28T08:05:00Z" });
  op("op_batch_1", "ap_batch_partial", 1, { target_id: "cmp_meta_hcm_lead_set1_ad1", account_id: "acc_meta_hcm", provider: "meta", op_kind: "PAUSE_ENTITY", before_json: { status: "active" }, desired_json: { status: "paused" }, expected_config_version: 1, provider_receipt: "demo-rcpt-b1", state: "VERIFIED", submitted_at: "2026-11-28T08:01:00Z", verified_at: "2026-11-28T08:02:00Z", created_at: "2026-11-28T08:00:00Z", updated_at: "2026-11-28T08:02:00Z" });
  op("op_batch_2", "ap_batch_partial", 2, { target_id: "cmp_meta_hcm_lead_set2_ad2", account_id: "acc_meta_hcm", provider: "meta", op_kind: "PAUSE_ENTITY", before_json: { status: "active" }, desired_json: { status: "paused" }, expected_config_version: 1, provider_receipt: "demo-rcpt-b2", state: "VERIFIED", submitted_at: "2026-11-28T08:01:00Z", verified_at: "2026-11-28T08:03:00Z", created_at: "2026-11-28T08:00:00Z", updated_at: "2026-11-28T08:03:00Z" });
  op("op_batch_3", "ap_batch_partial", 3, { target_id: "cmp_meta_hcm_lead_set2_ad1", account_id: "acc_meta_hcm", provider: "meta", op_kind: "PAUSE_ENTITY", before_json: { status: "active" }, desired_json: { status: "paused" }, expected_config_version: 1, provider_receipt: null, state: "FAILED", error_code: "permissions", error_message: "Nền tảng từ chối: thiếu quyền trên mẫu quảng cáo này", submitted_at: "2026-11-28T08:01:00Z", created_at: "2026-11-28T08:00:00Z", updated_at: "2026-11-28T08:04:00Z" });
  // Saga chuyển ngân sách: giảm Meta thành công, tăng YouTube thất bại
  plan("ap_saga_partial", { proposal_id: "scn_b", kind: "REALLOCATE_BUDGET", title: "Chuyển 100.000đ/ngày từ Meta HN Retarget sang YouTube", actor_id: "usr_minhanh", actor_kind: "human", policy_id: "pol_v4", policy_version: 4, idempotency_key: "idem_saga_1125", approval_id: null, saga: true, state: "partial", summary: J({ message: "Giảm Meta đã xác minh; tăng YouTube bị từ chối. Ngân sách được tính lại, cần đề xuất bù." }), created_at: "2026-11-25T03:00:00Z", updated_at: "2026-11-25T03:06:00Z" });
  op("op_saga_1", "ap_saga_partial", 1, { target_id: "cmp_meta_hn_rt", account_id: "acc_meta_hn", provider: "meta", op_kind: "UPDATE_DAILY_BUDGET", before_json: { daily_budget_minor: "500000" }, desired_json: { daily_budget_minor: "400000" }, expected_config_version: 5, provider_receipt: "demo-rcpt-saga-1", state: "VERIFIED", submitted_at: "2026-11-25T03:01:00Z", verified_at: "2026-11-25T03:02:00Z", created_at: "2026-11-25T03:00:00Z", updated_at: "2026-11-25T03:02:00Z" });
  op("op_saga_2", "ap_saga_partial", 2, { target_id: "cmp_gg_yt_video", account_id: "acc_gg_yt", provider: "google", op_kind: "UPDATE_DAILY_BUDGET", before_json: { daily_budget_minor: "250000" }, desired_json: { daily_budget_minor: "350000" }, expected_config_version: 3, provider_receipt: null, state: "FAILED", error_code: "CAPABILITY_UNAVAILABLE", error_message: "Loại chiến dịch Video chưa kiểm thử đổi ngân sách (capability unknown)", created_at: "2026-11-25T03:00:00Z", updated_at: "2026-11-25T03:05:00Z" });

  // ---------- Budget envelope ----------
  push("budget_envelopes", { id: "env_2026_11", tenant_id: T1, name: "Ngân sách quảng cáo tháng 11/2026", scope: J({ all_accounts: true }), period_start: "2026-11-01", period_end: "2026-11-30", ceiling_minor: 144n * M, actual_spend_minor: 120n * M, committed_forecast_minor: 6_050_000n, reserved_minor: 0n, safety_buffer_minor: 3n * M, currency: "VND", forecast_reliable: true, created_at: "2026-10-30T02:00:00Z" });
  push("budget_envelopes", { id: "env_b_11", tenant_id: T2, name: "Ngân sách B tháng 11", scope: J({ all_accounts: true }), period_start: "2026-11-01", period_end: "2026-11-30", ceiling_minor: 18n * M, actual_spend_minor: 15n * M, committed_forecast_minor: 1n * M, reserved_minor: 0n, safety_buffer_minor: 500_000n, currency: "VND", forecast_reliable: true, created_at: "2026-10-30T02:00:00Z" });
  push("budget_reservations", { id: "res_hist_verified", tenant_id: T1, envelope_id: "env_2026_11", action_id: "op_hist_verified", amount_minor: 1_000_000n, lease_until: "2026-11-20T04:00:00Z", state: "committed", created_at: "2026-11-20T03:00:05Z" });

  // ---------- Allocation scenarios ----------
  const scn = (id: string, name: string, vector: Record<string, string>, state: string, forecast: unknown, version = 1) => {
    const constraints = { total_minor: "144000000", min: { meta: "50000000", tiktok: "20000000", google: "25000000" }, max: { meta: "90000000", tiktok: "45000000", google: "60000000" }, test_reserve_minor: "7200000", locked: {} };
    const assumptions = { sales_capacity_customers: 135, aov_minor: "6000000", close_rate: 0.1, note: "Dự báo theo khoảng, không phải cam kết" };
    push("allocation_scenarios", { id, tenant_id: T1, plan_id: "gp_2026_11", envelope_id: "env_2026_11", name, scenario_version: version, vector: J(vector), constraints: J(constraints), assumptions: J(assumptions), forecast_interval: J(forecast), payload_hash: hashPayload({ vector, constraints, version }), state, created_by: "usr_minhanh", created_at: "2026-11-24T03:00:00Z" });
  };
  scn("scn_current", "Hiện tại", { meta: "72000000", tiktok: "36000000", google: "36000000" }, "approved", { new_customers: { low: 108, mid: 118, high: 126 }, revenue_minor: { low: "648000000", high: "756000000" } });
  scn("scn_a", "Phương án A: tăng Meta", { meta: "78000000", tiktok: "30000000", google: "36000000" }, "evaluated", { new_customers: { low: 110, mid: 121, high: 130 }, revenue_minor: { low: "660000000", high: "780000000" } });
  scn("scn_b", "Phương án B: tăng Google", { meta: "70000000", tiktok: "28000000", google: "46000000" }, "partial", { new_customers: { low: 106, mid: 120, high: 133 }, revenue_minor: { low: "636000000", high: "798000000" } }, 2);

  // ---------- Assets & creatives ----------
  const asset = (id: string, name: string, mime: string, w: number | null, h: number | null, dur: number | null, license: string, owner: string, expires: string | null, scan = "clean") =>
    push("assets", { id, tenant_id: T1, name, storage_key: `${T1}/assets/${id}`, mime, width: w, height: h, duration_s: dur, checksum: hashPayload({ a: id }), license_scope: license, owner, expires_at: expires, scan_state: scan, created_at: "2026-11-01T02:00:00Z" });
  asset("ast_img_report", "anh-bao-cao-3-gio.png", "image/png", 1080, 1350, null, "Sở hữu nội bộ", "TAKI Design", null);
  asset("ast_img_result", "ket-qua-30-ngay.png", "image/png", 1080, 1080, null, "Sở hữu nội bộ", "TAKI Design", null);
  asset("ast_img_offer", "uu-dai-thang-11.png", "image/png", 1080, 1350, null, "Sở hữu nội bộ", "TAKI Design", null);
  asset("ast_vid_5jobs", "ai-lam-thay-5-viec.mp4", "video/mp4", 1080, 1920, 28, "Sở hữu nội bộ", "TAKI Media", null);
  asset("ast_music", "nhac-nen-upbeat.mp3", "audio/mpeg", null, null, 30, "Giấy phép thương mại 12 tháng", "Thư viện nhạc (minh hoạ)", "2026-11-15");
  asset("ast_testimonial", "video-hoc-vien.mp4", "video/mp4", 1080, 1920, 45, "Chưa có giấy đồng ý của học viên", "Học viên minh hoạ", null, "pending");

  const crv = (id: string, name: string, format: string, status: string, hook: string, message: string, tags: string[], style: unknown, metrics: unknown, versions: { no: number; content: Record<string, unknown>; assets: string[]; claims: string[]; offer: string | null; state: string; approved_by?: string }[]) => {
    const cur = versions[versions.length - 1].no;
    const approved = versions.filter((v) => v.state === "approved").map((v) => v.no).pop() ?? null;
    push("creatives", { id, tenant_id: T1, product_id: "prd_abs", brand_id: "brand_abs", name, current_version: cur, approved_version: approved, status, format, hook_tag: hook, message_tag: message, tags, thumbnail_style: J(style), metrics: J(metrics), created_by: "usr_thuha", created_at: "2026-11-05T02:00:00Z" });
    for (const v of versions) {
      const ch = hashPayload({ content: v.content, assets: v.assets, claims: v.claims, offer: v.offer });
      push("creative_versions", { id: `${id}_v${v.no}`, tenant_id: T1, creative_id: id, version_no: v.no, content: J(v.content), asset_ids: v.assets, claim_ids: v.claims, offer_id: v.offer, content_hash: ch, approval_hash: v.state === "approved" ? ch : null, approved_by: v.state === "approved" ? v.approved_by ?? "usr_quang" : null, approved_at: v.state === "approved" ? "2026-11-10T03:00:00Z" : null, state: v.state, created_by: "usr_thuha", created_at: addDays("2026-11-05T02:00:00Z", v.no) });
    }
  };
  const content = (headline: string, body: string, cta: string, extra: Record<string, unknown> = {}) => ({ headline, body, cta, landing_url: "https://example.com/ai-business-systems", ...extra });
  crv("crv_hook_report", "Hook: 3 giờ mỗi ngày cho báo cáo", "image", "approved", "Nỗi đau", "Tiết kiệm thời gian", ["meta", "báo cáo"], { kicker: "CHỦ DOANH NGHIỆP", title: "3 giờ mỗi ngày cho báo cáo?", sub: "Để hệ thống AI làm thay", tone: "blue" }, { ctr: 0.016, spend_minor: "18400000", qualified_leads: 196 }, [
    { no: 1, content: content("Mỗi ngày bạn mất 3 giờ cho báo cáo?", "Hệ thống AI tổng hợp số liệu bán hàng mỗi sáng.", "Đăng ký tư vấn"), assets: ["ast_img_report"], claims: ["clm_modules"], offer: null, state: "approved" },
    { no: 2, content: content("Mỗi ngày bạn mất 3 giờ cho báo cáo?", "AI Business Systems giúp đội ngũ tự động hoá báo cáo, học trực tiếp 2 ngày trên dữ liệu doanh nghiệp.", "Đăng ký tư vấn"), assets: ["ast_img_report"], claims: ["clm_modules", "clm_format"], offer: null, state: "approved" }
  ]);
  crv("crv_result_30", "Kết quả sau 30 ngày áp dụng", "image", "in_review", "Kết quả", "Chuyển đổi số", ["meta", "kết quả"], { kicker: "SAU 30 NGÀY", title: "Báo cáo tự chạy mỗi sáng", sub: "Hỗ trợ triển khai 30 ngày", tone: "navy" }, { ctr: 0.012, spend_minor: "9100000", qualified_leads: 88 }, [
    { no: 1, content: content("Sau 30 ngày: báo cáo tự chạy mỗi sáng", "Hỗ trợ triển khai 30 ngày sau khoá học.", "Xem chương trình"), assets: ["ast_img_result"], claims: ["clm_warranty"], offer: null, state: "in_review" }
  ]);
  crv("crv_offer_nov", "Ưu đãi Tháng 11", "image", "approved", "Ưu đãi", "Khuyến mãi", ["meta", "tiktok", "ưu đãi"], { kicker: "ƯU ĐÃI THÁNG 11", title: "Tặng buổi triển khai 1-1", sub: "Thanh toán trong tháng 11", tone: "orange" }, { ctr: 0.0125, spend_minor: "12600000", qualified_leads: 102 }, [
    { no: 1, content: content("Tặng buổi triển khai 1-1 trong tháng 11", "Đăng ký AI Business Systems và thanh toán trong tháng 11 để nhận buổi triển khai riêng.", "Nhận ưu đãi"), assets: ["ast_img_offer"], claims: ["clm_offer_nov"], offer: "off_nov", state: "approved" }
  ]);
  crv("crv_tiktok_5jobs", "AI làm thay 5 việc", "video", "in_review", "Danh sách", "Năng suất", ["tiktok", "video"], { kicker: "VIDEO 28 GIÂY", title: "AI làm thay 5 việc", sub: "Cho chủ doanh nghiệp bận rộn", tone: "purple" }, { ctr: 0.0098, spend_minor: "7300000", qualified_leads: 61 }, [
    { no: 1, content: content("AI làm thay 5 việc cho chủ doanh nghiệp", "Báo cáo, chăm sóc khách, nhắc việc, soạn nội dung, tổng hợp cuộc họp.", "Tìm hiểu thêm"), assets: ["ast_vid_5jobs", "ast_music"], claims: ["clm_modules"], offer: null, state: "in_review" }
  ]);
  crv("crv_google_rsa", "Google RSA hệ thống AI", "text", "approved", "Tìm kiếm", "Giải pháp", ["google", "search"], { kicker: "GOOGLE SEARCH", title: "Hệ thống AI cho doanh nghiệp", sub: "Học 2 ngày, áp dụng ngay", tone: "green" }, { ctr: 0.061, spend_minor: "18000000", qualified_leads: 200 }, [
    { no: 1, content: content("Hệ thống AI cho doanh nghiệp | Học 2 ngày", "Thực hành trên dữ liệu thật của doanh nghiệp. Hỗ trợ triển khai 30 ngày.", "Đăng ký"), assets: [], claims: ["clm_format", "clm_warranty"], offer: null, state: "approved" }
  ]);
  crv("crv_offer_oct_draft", "Ưu đãi giảm 500.000đ (dùng lại)", "image", "draft", "Ưu đãi", "Khuyến mãi", ["meta", "ưu đãi"], { kicker: "GIẢM 500.000Đ", title: "Học AI cho doanh nghiệp", sub: "Ưu đãi có thời hạn", tone: "red" }, {}, [
    { no: 1, content: content("Giảm 500.000đ học phí AI Business Systems", "Ưu đãi có thời hạn. Học phí 5.900.000đ.", "Đăng ký ngay"), assets: ["ast_img_offer"], claims: ["clm_offer_oct", "clm_price_59m"], offer: "off_oct", state: "draft" }
  ]);
  crv("crv_revenue_claim", "Tăng doanh thu 300% (bị từ chối)", "image", "rejected", "Kết quả", "Cam kết", ["meta"], { kicker: "CASE STUDY", title: "Tăng doanh thu 300%", sub: "Nhờ hệ thống AI", tone: "gray" }, {}, [
    { no: 1, content: content("Tăng doanh thu 300% nhờ AI", "Học viên tăng doanh thu gấp 3 sau khoá học.", "Đăng ký"), assets: ["ast_testimonial"], claims: ["clm_revenue_300", "clm_testimonial"], offer: null, state: "rejected" }
  ]);
  push("creative_briefs", { id: "brf_dec", tenant_id: T1, product_id: "prd_abs", audience: "Chủ doanh nghiệp SME 30-50 tuổi, đội 10-50 người", objective: "Lead đạt", pain_point: "Mất nhiều giờ mỗi tuần tổng hợp báo cáo thủ công", offer_id: null, evidence_claim_ids: ["clm_modules", "clm_format", "clm_warranty"], placement: "Meta Feed, TikTok In-feed", format: "Ảnh 4:5 và video 9:16", ideas: J([{ hook: "Bạn đọc báo cáo hay báo cáo đọc bạn?", angle: "Nỗi đau thời gian", needs_verification: [] }, { hook: "Sáng thứ Hai không còn chờ số liệu", angle: "Kết quả cụ thể", needs_verification: ["Cần số liệu nguồn nếu nêu thời gian tiết kiệm"] }]), created_by: "usr_thuha", created_at: "2026-11-27T03:00:00Z" });

  // ---------- Campaign drafts ----------
  push("campaign_drafts", { id: "drf_dec_meta", tenant_id: T1, account_id: "acc_meta_hn", goal_plan_id: "gp_2026_11", name: "ABS HN Lead tháng 12", step: "budget_schedule", config: J({ goal: { objective: "Lead", product_id: "prd_abs", kpi: "qualified_leads" }, account: { account_id: "acc_meta_hn", campaign_type: "Lead form" }, budget_schedule: { total_minor: "30000000", days: 14, start: "2026-12-01", timezone: "Asia/Ho_Chi_Minh" } }), validation: J({}), status: "draft", created_by: "usr_hoang", created_at: "2026-11-28T03:00:00Z" });
  push("campaign_drafts", { id: "drf_review_google", tenant_id: T1, account_id: "acc_gg_search", goal_plan_id: "gp_2026_11", name: "Search giải pháp AI · đầu tháng 12", step: "review", config: J({ goal: { objective: "Lead", product_id: "prd_abs", kpi: "qualified_leads" }, account: { account_id: "acc_gg_search", campaign_type: "Search" }, budget_schedule: { total_minor: "30000000", days: 14, start: "2026-12-01", end: "2026-12-14", timezone: "Asia/Ho_Chi_Minh", daily_minor: "2142857" }, audience_or_signals: { locations: ["Hà Nội", "TP HCM"], keywords: ["phần mềm ai doanh nghiệp", "tự động hoá báo cáo"] }, creative_tracking: { creative_ids: ["crv_google_rsa", "crv_offer_oct_draft"], landing_url: "https://example.com/ai-business-systems", utm: "utm_source=google&utm_medium=cpc&utm_campaign=abs_dec" } }), validation: J({}), status: "draft", created_by: "usr_hoang", created_at: "2026-11-28T05:00:00Z" });

  // ---------- Experiments & learning ----------
  const exp = (id: string, r: Record<string, unknown>) => push("experiments", { id, tenant_id: T1, created_by: "usr_minhanh", ...r, guardrails: J(r.guardrails), design: J(r.design), variants: J(r.variants), result: J(r.result ?? {}) });
  exp("exp_hook_ab", { name: "Hook A/B: nỗi đau báo cáo và kết quả 30 ngày", hypothesis: "Hook nêu nỗi đau cụ thể tạo nhiều lead đạt hơn hook kết quả", primary_metric: "qualified_leads", guardrails: [{ metric: "cost_per_qualified_lead", max_minor: "156000" }], design: { design: "native_split", min_conversions_per_variant: 30, min_exposures_per_variant: 1000, min_maturity_days: 7, alpha: 0.05 }, stopping_rule: "Dừng khi mỗi biến thể đạt 30 lead đạt và 14 ngày", randomization_unit: "Người dùng (TikTok split test)", scope_target_ids: ["cmp_tt_main_hook"], variants: [{ key: "A", name: "Hook kết quả 30 ngày", exposures: 400, conversions: 1 }, { key: "B", name: "Hook nỗi đau báo cáo", exposures: 400, conversions: 3 }], state: "running", started_at: "2026-11-25T01:00:00Z" });
  exp("exp_landing", { name: "Landing ngắn và landing dài", hypothesis: "Landing ngắn tăng tỷ lệ đăng ký mà không giảm tỷ lệ lead đạt", primary_metric: "qualified_leads", guardrails: [{ metric: "qualified_rate", min: 0.35 }], design: { design: "randomized", min_conversions_per_variant: 30, min_exposures_per_variant: 1000, min_maturity_days: 7, alpha: 0.05 }, stopping_rule: "21 ngày hoặc 60 lead đạt mỗi biến thể", randomization_unit: "Phiên truy cập", scope_target_ids: ["cmp_gg_search_generic"], variants: [{ key: "A", name: "Landing dài", exposures: 5200, conversions: 52 }, { key: "B", name: "Landing ngắn", exposures: 5100, conversions: 96 }], state: "concluded", started_at: "2026-10-20T01:00:00Z", ended_at: "2026-11-10T01:00:00Z", result: { winner: "B", lift: 0.88, interval: [0.0039, 0.0127], note: "Kết luận cho Google Search phạm vi này" } });
  exp("exp_posting_time", { name: "Giờ chạy tối và trưa (quan sát)", hypothesis: "Quảng cáo chạy buổi tối có tỷ lệ lead đạt cao hơn", primary_metric: "qualified_leads", guardrails: [], design: { design: "observational", min_conversions_per_variant: 30, min_exposures_per_variant: 1000, min_maturity_days: 7, alpha: 0.05 }, stopping_rule: "So sánh 4 tuần", randomization_unit: "Không ngẫu nhiên (quan sát)", scope_target_ids: ["cmp_meta_hcm_lead"], variants: [{ key: "A", name: "Trưa", exposures: 3000, conversions: 40 }, { key: "B", name: "Tối", exposures: 3100, conversions: 47 }], state: "inconclusive", started_at: "2026-10-01T01:00:00Z", ended_at: "2026-10-31T01:00:00Z", result: { note: "Thiết kế quan sát, có yếu tố mùa vụ, không kết luận nhân quả" } });
  exp("exp_contaminated", { name: "Ngân sách đều và ngân sách dồn cuối tuần", hypothesis: "Dồn ngân sách cuối tuần giảm chi phí lead đạt", primary_metric: "cost_per_qualified_lead", guardrails: [], design: { design: "randomized", min_conversions_per_variant: 30, min_exposures_per_variant: 1000, min_maturity_days: 7, alpha: 0.05 }, stopping_rule: "14 ngày", randomization_unit: "Ad set", scope_target_ids: ["cmp_meta_hn_rt"], variants: [{ key: "A", name: "Đều", exposures: 2000, conversions: 20 }, { key: "B", name: "Cuối tuần", exposures: 2100, conversions: 22 }], state: "contaminated", started_at: "2026-11-10T01:00:00Z", ended_at: "2026-11-25T03:00:00Z", result: { note: "Bị can thiệp bởi saga chuyển ngân sách 25/11 (override có lý do)" } });
  push("learning_records", { id: "lr_landing", tenant_id: T1, action_plan_id: null, experiment_id: "exp_landing", context: "Google Search, khách SME, tháng 10-11", hypothesis: "Landing ngắn tăng lead đạt", before_snapshot: J({ qualified_rate: 0.01 }), after_snapshot: J({ qualified_rate: 0.0188 }), outcome: "Landing ngắn tốt hơn trong phạm vi Google Search", confounders: ["Mùa vụ cuối năm"], scope: "Google Search · ABS", evaluation_at: "2026-11-10T01:00:00Z", created_at: "2026-11-10T02:00:00Z" });
  push("learning_records", { id: "lr_hcm_budget", tenant_id: T1, action_plan_id: "ap_hist_verified", experiment_id: null, context: "Tăng ngân sách ABS HCM Lead 20%", hypothesis: "Chi phí lead đạt giữ dưới trần", before_snapshot: J({ cost_per_qualified_lead_minor: "104000" }), after_snapshot: J({ cost_per_qualified_lead_minor: "112000" }), outcome: "Chi phí lead đạt tăng 7,7% nhưng vẫn dưới trần", confounders: ["Ưu đãi tháng 11 bắt đầu cùng lúc"], scope: "Meta · ABS HCM Lead", evaluation_at: "2026-11-23T03:00:00Z", created_at: "2026-11-23T03:00:00Z" });
  const lesson = (id: string, statement: string, scope: string, state: string, records: string[], reviewer: string | null) => push("lessons", { id, tenant_id: T1, record_ids: records, statement, scope, state, reviewer_id: reviewer, evidence: J({ records }), created_at: "2026-11-11T02:00:00Z" });
  lesson("les_landing_short", "Landing ngắn tăng lead đạt cho Google Search ABS", "Google Search · ABS · khách SME", "validated", ["lr_landing"], "usr_minhanh");
  lesson("les_budget_step", "Tăng ngân sách Meta từng bước nhỏ giữ chi phí lead đạt ổn định hơn tăng mạnh", "Meta · chiến dịch lead ABS", "reviewed", ["lr_hcm_budget"], "usr_minhanh");
  lesson("les_hook_pain", "Hook nỗi đau cụ thể có CTR cao hơn trên TikTok", "TikTok · ABS", "candidate", [], null);
  lesson("les_evening", "Chạy buổi tối hiệu quả hơn", "Meta HCM", "retired", [], "usr_minhanh");
  lesson("les_offer_deadline", "Ưu đãi có hạn chót rõ ràng tăng tỷ lệ chốt cuối tháng", "Toàn bộ kênh · ABS", "active", ["lr_hcm_budget"], "usr_khanh");

  // ---------- Alerts ----------
  const alert = (r: Record<string, unknown>) => push("alerts", { tenant_id: T1, count: 1, snoozed_until: null, resolution_reason: null, caused_by_alert_id: null, ...r, evidence: J(r.evidence ?? []), diagnosis: J(r.diagnosis ?? {}), timeline: J(r.timeline ?? []) });
  alert({ id: "alt_tt_tracking", fingerprint: "data:rule_freshness:src_tiktok_conv", rule_id: "arule_freshness", category: "data", severity: "P1", title: "Chuyển đổi TikTok lead form trễ hơn 24 giờ", summary: "Nguồn chuyển đổi chưa cập nhật từ 26/11 22:00; CPA trên báo cáo có thể bị phóng đại.", entity_id: "cmp_tt_lead_form", account_id: "acc_tt_lead", brand_id: "brand_abs", state: "investigating", assignee_id: "usr_lan", count: 3, first_seen: "2026-11-27T22:00:00Z", last_seen: "2026-11-29T02:10:00Z", evidence: [{ label: "Watermark nguồn chuyển đổi", value: "26/11/2026 22:00", ref: "src_tiktok_conv" }, { label: "Lead form CRM 27-29/11", value: "Vẫn ghi nhận 23 lead thô", ref: "src_crm" }, { label: "Sync gần nhất", value: "partial: 212 nhận, 96 bị loại", ref: "sync_tiktok_conv_0210" }], diagnosis: { observed_facts: ["Chi tiêu TikTok Lead form vẫn cập nhật đến 29/11", "Chuyển đổi nền tảng dừng sau 26/11 22:00", "CRM vẫn nhận lead từ form"], hypotheses: ["Sự kiện chuyển đổi bị lỗi phía nền tảng hoặc cấu hình pixel thay đổi"], evidence_refs: ["src_tiktok_conv", "sync_tiktok_conv_0210"], missing_evidence: ["Nhật ký thay đổi pixel trên TikTok", "Phản hồi từ đối tác hỗ trợ nền tảng"], confidence_reason: "Nhiều nguồn độc lập cho thấy lead vẫn đến nhưng chuyển đổi nền tảng không cập nhật", recommended_next_step: "Kiểm tra sự kiện pixel, chạy lại đồng bộ phạm vi 27-29/11; chặn scale phụ thuộc nguồn này" }, timeline: [{ at: "2026-11-27T22:00:00Z", text: "Phát hiện lần đầu" }, { at: "2026-11-28T02:10:00Z", text: "Lặp lại lần 2 (gộp theo fingerprint)" }, { at: "2026-11-28T03:00:00Z", text: "Vũ Lan nhận xử lý" }, { at: "2026-11-29T02:10:00Z", text: "Lặp lại lần 3, vẫn trễ" }] });
  alert({ id: "alt_tt_cpa", fingerprint: "performance:rule_cpa:cmp_tt_lead_form", rule_id: "arule_cpa", category: "performance", severity: "P2", title: "Chi phí lead đạt TikTok Lead form tăng 38%", summary: "Có thể do chuyển đổi trễ, đã liên kết với cảnh báo dữ liệu P1.", entity_id: "cmp_tt_lead_form", account_id: "acc_tt_lead", brand_id: "brand_abs", state: "open", caused_by_alert_id: "alt_tt_tracking", first_seen: "2026-11-28T02:10:00Z", last_seen: "2026-11-29T02:10:00Z", count: 2, evidence: [{ label: "Chi phí lead đạt 7 ngày", value: "186.000 đ", ref: "snap_2026_11_29_0950" }], diagnosis: { observed_facts: ["Chi phí lead đạt 7 ngày tăng"], hypotheses: ["Nguyên nhân giả định: chuyển đổi trễ (alt_tt_tracking)"], missing_evidence: ["Dữ liệu chuyển đổi 27-29/11"], confidence_reason: "Trùng thời điểm với sự cố dữ liệu", recommended_next_step: "Chờ xử lý cảnh báo dữ liệu trước khi kết luận" } });
  alert({ id: "alt_tt_token", fingerprint: "connection:rule_token:acc_tt_video", rule_id: "arule_token", category: "connection", severity: "P1", title: "Token TikTok · Video hết hạn", summary: "Không đọc được số liệu từ 25/11. Cần quản trị viên uỷ quyền lại.", entity_id: null, account_id: "acc_tt_video", brand_id: "brand_abs", state: "acknowledged", assignee_id: "usr_khanh", first_seen: "2026-11-25T01:00:00Z", last_seen: "2026-11-29T02:10:00Z", count: 5, evidence: [{ label: "Lỗi đồng bộ", value: "AUTH_EXPIRED", ref: "sync_tiktok_video_fail" }], diagnosis: { observed_facts: ["Đồng bộ thất bại với lỗi xác thực từ 25/11"], hypotheses: [], missing_evidence: [], confidence_reason: "Lỗi xác thực rõ ràng từ nền tảng", recommended_next_step: "Uỷ quyền lại kết nối TikTok · Video" } });
  alert({ id: "alt_gg_missing", fingerprint: "data:rule_completeness:acc_gg_academy", rule_id: "arule_completeness", category: "data", severity: "P2", title: "Thiếu số liệu chi tiêu 28/11 · Taki Academy Search", summary: "Báo cáo tổng tháng đánh dấu một phần; chặn quyết định cần tổng đủ.", entity_id: "cmp_gg_acad_search", account_id: "acc_gg_academy", brand_id: "brand_academy", state: "open", first_seen: "2026-11-29T02:50:00Z", last_seen: "2026-11-29T02:50:00Z", evidence: [{ label: "Ngày thiếu", value: "28/11/2026", ref: "sync_google_0250" }] });
  alert({ id: "alt_offer_expiring", fingerprint: "content:rule_offer:off_nov", rule_id: "arule_offer", category: "content", severity: "P2", title: "Ưu đãi Tháng 11 hết hạn sau 30/11", summary: "2 mẫu đang chạy dùng ưu đãi này; cần thay hoặc tạm dừng trước 01/12.", entity_id: "crv_offer_nov", account_id: null, brand_id: "brand_abs", state: "open", first_seen: "2026-11-28T01:00:00Z", last_seen: "2026-11-29T01:00:00Z", count: 2, evidence: [{ label: "Hạn ưu đãi", value: "30/11/2026 23:59", ref: "off_nov" }] });
  alert({ id: "alt_capacity_hcm", fingerprint: "capacity:rule_capacity:branch_hcm", rule_id: "arule_capacity", category: "capacity", severity: "P3", title: "Sales TP HCM gần đầy công suất (92%)", summary: "Tăng lead HCM có thể làm chậm phản hồi; cân nhắc trước khi scale.", entity_id: null, account_id: "acc_meta_hcm", brand_id: "brand_abs", state: "open", first_seen: "2026-11-29T00:00:00Z", last_seen: "2026-11-29T00:00:00Z", evidence: [{ label: "Lịch tư vấn tuần này", value: "33/36 slot", ref: "clm_capacity_hcm" }] });
  alert({ id: "alt_spend_pacing", fingerprint: "spend:rule_pacing:env_2026_11", rule_id: "arule_pacing", category: "spend", severity: "P3", title: "Nhịp chi tháng 11 đạt 83% ngân sách", summary: "Chi 120/144 triệu; còn 1 ngày trong kỳ.", entity_id: null, account_id: null, brand_id: null, state: "snoozed", snoozed_until: "2026-11-30T02:00:00Z", first_seen: "2026-11-28T02:00:00Z", last_seen: "2026-11-29T02:00:00Z", count: 2 });
  alert({ id: "alt_resolved_pixel", fingerprint: "data:rule_freshness:src_meta_pixel", rule_id: "arule_freshness", category: "data", severity: "P2", title: "Pixel Meta mất sự kiện Lead 3 giờ", summary: "Đã xử lý: sự kiện về lại và đối soát khớp CRM.", entity_id: null, account_id: "acc_meta_hn", brand_id: "brand_abs", state: "resolved", resolution_reason: "Đã sửa thẻ pixel trên landing và đối soát lại 3 giờ bị thiếu", first_seen: "2026-11-15T02:00:00Z", last_seen: "2026-11-15T05:00:00Z", assignee_id: "usr_lan" });

  // ---------- Reports, assistant ----------
  push("report_jobs", { id: "rpt_weekly", tenant_id: T1, title: "Báo cáo điều hành tuần", scope: J({ period: "7d", basis: "business" }), format: "html", snapshot_id: snapNov, requester_id: "usr_khanh", schedule: "Thứ Hai 08:00", include_pii: false, state: "ready", storage_key: `${T1}/reports/rpt_weekly.html`, created_at: "2026-11-23T01:00:00Z" });
  push("report_jobs", { id: "rpt_month_channel", tenant_id: T1, title: "Hiệu quả theo kênh tháng 11", scope: J({ period: "2026-11", basis: "internal" }), format: "csv", snapshot_id: snapNov, requester_id: "usr_minhanh", schedule: "Ngày 1 hằng tháng", include_pii: false, state: "ready", storage_key: `${T1}/reports/rpt_month_channel.csv`, created_at: "2026-11-28T01:00:00Z" });
  push("assistant_threads", { id: "thr_cpa", tenant_id: T1, user_id: "usr_khanh", title: "Tại sao CPA TikTok tăng?", created_at: "2026-11-29T02:30:00Z" });
  push("assistant_threads", { id: "thr_budget", tenant_id: T1, user_id: "usr_khanh", title: "Phân bổ ngân sách tháng 12", created_at: "2026-11-28T02:30:00Z" });

  // ---------- Audit trail (KPI → đề xuất → duyệt → lệnh → kết quả) ----------
  const audit = (id: string, actor: string, actorName: string, action: string, objType: string, objId: string, summary: string, corr: string, at: string) =>
    push("audit_events", { id, tenant_id: T1, actor, actor_name: actorName, action, object_type: objType, object_id: objId, before_hash: null, after_hash: null, summary, correlation_id: corr, request_id: `req_${id}`, occurred_at: at });
  audit("aud_01", "usr_khanh", "Nguyễn Khánh", "goal_plan.activated", "goal_plan", "gp_2026_11", "Kích hoạt kế hoạch tháng 11/2026 phiên bản 2", "corr_gp_2026_11", "2026-10-30T17:00:00Z");
  audit("aud_02", "usr_khanh", "Nguyễn Khánh", "policy.approved", "automation_policy", "pol_v4", "Duyệt chính sách tự động v4 (bounded)", "corr_pol_v4", "2026-11-10T02:00:00Z");
  audit("aud_03", "usr_hoang", "Lê Hoàng", "recommendation.created", "recommendation", "rec_hist_verified", "Tạo đề xuất tăng ngân sách ABS HCM Lead 500.000 → 600.000đ/ngày", "corr_rec_hist_verified", "2026-11-20T02:00:00Z");
  audit("aud_04", "usr_minhanh", "Trần Minh Anh", "approval.granted", "recommendation", "rec_hist_verified", "Duyệt đề xuất (payload hash khớp)", "corr_rec_hist_verified", "2026-11-20T03:00:00Z");
  audit("aud_05", "system", "Gateway", "action.queued", "action_plan", "ap_hist_verified", "Xếp hàng lệnh, giữ chỗ ngân sách 1.000.000đ", "corr_rec_hist_verified", "2026-11-20T03:00:05Z");
  audit("aud_06", "system", "Gateway", "action.submitted", "action_operation", "op_hist_verified", "Gửi lệnh tới Meta (demo adapter)", "corr_rec_hist_verified", "2026-11-20T03:30:00Z");
  audit("aud_07", "system", "Gateway", "action.verified", "action_operation", "op_hist_verified", "Đối soát: ngân sách trên nền tảng = 600.000đ", "corr_rec_hist_verified", "2026-11-20T03:31:00Z");
  audit("aud_08", "system", "Learning", "lesson.candidate", "learning_record", "lr_hcm_budget", "Ghi nhận kết quả sau 72 giờ", "corr_rec_hist_verified", "2026-11-23T03:00:00Z");
  audit("aud_09", "usr_minhanh", "Trần Minh Anh", "approval.rejected", "recommendation", "rec_rejected", "Từ chối: mức tăng 50% vượt chính sách", "corr_rec_rejected", "2026-11-26T05:00:00Z");
  audit("aud_10", "usr_hoang", "Lê Hoàng", "action.partial", "action_plan", "ap_batch_partial", "Tạm dừng 3 mẫu: 2 xác minh, 1 thất bại", "corr_ap_batch_partial", "2026-11-28T08:05:00Z");
  audit("aud_11", "usr_lan", "Vũ Lan", "alert.assigned", "alert", "alt_tt_tracking", "Nhận xử lý cảnh báo dữ liệu TikTok", "corr_alt_tt", "2026-11-28T03:00:00Z");
  audit("aud_12", "usr_khanh", "Nguyễn Khánh", "membership.updated", "membership", "mem_mai", "Giới hạn phạm vi Đặng Mai vào brand AI Business Systems", "corr_mem_mai", "2026-11-18T02:00:00Z");
  audit("aud_13", "usr_quang", "Đỗ Quang", "creative.approved", "creative_version", "crv_hook_report_v2", "Duyệt phiên bản 2 (content hash)", "corr_crv_hook", "2026-11-10T03:00:00Z");
  audit("aud_14", "usr_minhanh", "Trần Minh Anh", "allocation.saga_partial", "action_plan", "ap_saga_partial", "Chuyển ngân sách: giảm Meta xác minh, tăng YouTube thất bại", "corr_ap_saga", "2026-11-25T03:06:00Z");
  audit("aud_15", "system", "Gateway", "action.unknown", "action_operation", "op_timeout_applied", "Hết thời gian chờ sau khi gửi: chuyển sang đối soát, không gửi lại", "corr_ap_timeout_applied", "2026-11-29T02:41:00Z");

  // Job đối soát cho lệnh timeout (worker xử lý khi khởi động)
  push("jobs", { id: "job_seed_reconcile", tenant_id: T1, queue: "actions", kind: "reconcile_operation", payload: J({ operation_id: "op_timeout_applied" }), payload_version: 1, idempotency_key: "reconcile:op_timeout_applied:seed", correlation_id: "corr_ap_timeout_applied", state: "queued", attempts: 0, max_attempts: 5, run_after: "2026-11-29T02:42:00Z", created_at: "2026-11-29T02:41:00Z", updated_at: "2026-11-29T02:41:00Z" });

  // Dữ liệu bổ sung theo module
  applyExtras(push, anchor);

  // Bỏ field undefined
  for (const rows of Object.values(t)) for (const r of rows) for (const k of Object.keys(r)) if (r[k] === undefined) delete r[k];
  return { anchor, tables: t, demoPlatformState: demoState };
}

export type { JsonValue };
