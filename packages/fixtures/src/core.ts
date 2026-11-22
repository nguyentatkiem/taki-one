/**
 * Fixtures lõi: tenant, người dùng, dự án, website, kết nối, chỉ số GSC/GA4, CRM, attribution, chi phí,
 * policy, ngân sách, agent, cảnh báo. Số vàng (docs/02_data_api.md mục 10):
 * 48.000 clicks / 1.200.000 impressions; 42.000 organic sessions; 400 lead hợp lệ, 320 đủ chuẩn, 80 đơn xác nhận;
 * doanh thu phân bổ 480 triệu; chi phí SEO 90 triệu. Các nguồn KHÔNG nối identity toàn phần.
 */
import { DEMO_ANCHOR, ago, at, days, daysAgo, distribute, hoursAgo, pad, rng, sha, type Row } from "./util";

export const T = { taki: "tn_taki", beta: "tn_beta" } as const;
export const P = { academy: "prj_academy", remin: "prj_remin", angia: "prj_angia", beta: "prj_beta" } as const;
export const S = { academy: "site_academy", remin: "site_remin", angia: "site_angia", beta: "site_beta" } as const;
export const DOMAIN = { academy: "demo.taki.vn", remin: "demo.remin.vn", angia: "demo.noithatangia.vn", beta: "demo.beta-shop.vn" } as const;

export const U = {
  bao: "usr_bao", lan: "usr_lan", minh: "usr_minh", thu: "usr_thu", nam: "usr_nam", hoa: "usr_hoa", tuan: "usr_tuan",
  linh: "usr_linh", duc: "usr_duc", ha: "usr_ha", huy: "usr_huy", my: "usr_my", thanh: "usr_thanh", agent: "usr_ai_service"
} as const;

/** Người dùng demo đăng nhập bằng email (không mật khẩu; chỉ ở APP_MODE=demo). */
export const DEMO_LOGINS = [
  { email: "bao@example.com", label: "Trần Quốc Bảo · Owner / CEO (2 doanh nghiệp)" },
  { email: "lan@example.com", label: "Phạm Ngọc Lan · SEO Lead" },
  { email: "minh@example.com", label: "Lê Hoàng Minh · Technical SEO" },
  { email: "thu@example.com", label: "Đỗ Anh Thư · Content Strategist" },
  { email: "nam@example.com", label: "Vũ Đức Nam · Writer (chỉ TAKI Academy)" },
  { email: "hoa@example.com", label: "Ngô Thị Hoa · Subject Expert" },
  { email: "tuan@example.com", label: "Bùi Anh Tuấn · Publisher" },
  { email: "linh@example.com", label: "Hồ Mỹ Linh · Analyst" },
  { email: "duc@example.com", label: "Trịnh Văn Đức · Developer" },
  { email: "ha@example.com", label: "Mai Thanh Hà · Tenant Admin" },
  { email: "huy@example.com", label: "Quách Gia Huy · Agency viewer (chỉ Nội thất An Gia)" },
  { email: "my@example.com", label: "Đặng Thảo My · Writer ở Academy, SEO Lead ở REMIN" },
  { email: "thanh@example.com", label: "Lý Thanh · Owner tenant Beta (kiểm thử cách ly)" }
];

export const PERIOD = { start: "2026-11-01", end: "2026-11-28", prevStart: "2026-10-04", prevEnd: "2026-10-31", month: "2026-11" } as const;
export const DEFINITION_VERSION = "metrics_v1";
export const ATTRIBUTION_MODEL = "demo_last_non_direct_v1";

const created = daysAgo(120);

export function coreTables(): Record<string, Row[]> {
  const r = rng(20261129);
  const t: Record<string, Row[]> = {};
  const push = (name: string, ...rows: Row[]) => { (t[name] ??= []).push(...rows); };

  push("tenants",
    { id: T.taki, name: "TAKI GROUP (minh hoạ)", slug: "taki-demo", timezone: "Asia/Ho_Chi_Minh", currency: "VND", status: "active", is_demo: true, two_person_rule: true, created_at: created },
    { id: T.beta, name: "Công ty Beta (tenant kiểm thử cách ly)", slug: "beta-demo", timezone: "Asia/Ho_Chi_Minh", currency: "VND", status: "active", is_demo: true, two_person_rule: false, created_at: created }
  );

  const users: [string, string, string][] = [
    [U.bao, "Trần Quốc Bảo", "bao@example.com"], [U.lan, "Phạm Ngọc Lan", "lan@example.com"], [U.minh, "Lê Hoàng Minh", "minh@example.com"],
    [U.thu, "Đỗ Anh Thư", "thu@example.com"], [U.nam, "Vũ Đức Nam", "nam@example.com"], [U.hoa, "Ngô Thị Hoa", "hoa@example.com"],
    [U.tuan, "Bùi Anh Tuấn", "tuan@example.com"], [U.linh, "Hồ Mỹ Linh", "linh@example.com"], [U.duc, "Trịnh Văn Đức", "duc@example.com"],
    [U.ha, "Mai Thanh Hà", "ha@example.com"], [U.huy, "Quách Gia Huy", "huy@example.com"], [U.my, "Đặng Thảo My", "my@example.com"],
    [U.thanh, "Lý Thanh", "thanh@example.com"], [U.agent, "AI service identity", "ai-service@internal.invalid"]
  ];
  push("users", ...users.map(([id, name, email]) => ({ id, name, email, status: "active", mfa_enabled: id === U.bao || id === U.ha, created_at: created })));

  const mem = (id: string, tenant: string, user: string, roles: string[], projects: string[] | null, projectRoles: Record<string, string[]> = {}) =>
    ({ id, tenant_id: tenant, user_id: user, roles, project_ids: projects, project_roles: projectRoles, status: "active", created_at: created, updated_at: created, version: 1 });
  push("memberships",
    mem("mem_bao", T.taki, U.bao, ["owner"], null),
    mem("mem_lan", T.taki, U.lan, ["seo_lead"], null),
    mem("mem_minh", T.taki, U.minh, ["technical_seo"], null),
    mem("mem_thu", T.taki, U.thu, ["content_strategist"], null),
    mem("mem_nam", T.taki, U.nam, ["writer"], [P.academy]),
    mem("mem_hoa", T.taki, U.hoa, ["subject_expert"], [P.academy, P.remin]),
    mem("mem_tuan", T.taki, U.tuan, ["publisher"], null),
    mem("mem_linh", T.taki, U.linh, ["analyst"], null),
    mem("mem_duc", T.taki, U.duc, ["developer"], null),
    mem("mem_ha", T.taki, U.ha, ["tenant_admin"], null),
    mem("mem_huy", T.taki, U.huy, ["client_viewer"], [P.angia]),
    mem("mem_my", T.taki, U.my, ["writer"], [P.academy, P.remin], { [P.remin]: ["seo_lead"] }),
    mem("mem_agent", T.taki, U.agent, ["ai_service"], null),
    mem("mem_bao_beta", T.beta, U.bao, ["client_viewer"], null),
    mem("mem_thanh", T.beta, U.thanh, ["owner"], null)
  );

  push("brands",
    { id: "brd_taki", tenant_id: T.taki, name: "TAKI Academy", created_at: created },
    { id: "brd_remin", tenant_id: T.taki, name: "REMIN", created_at: created },
    { id: "brd_angia", tenant_id: T.taki, name: "Khách hàng agency: Nội thất An Gia (hư cấu)", created_at: created },
    { id: "brd_beta", tenant_id: T.beta, name: "Beta Shop", created_at: created }
  );

  const proj = (id: string, tenant: string, brand: string, name: string, industry: string, description: string, owner: string, onboarding: Record<string, unknown>) =>
    ({ id, tenant_id: tenant, brand_id: brand, name, industry, description, status: "active", timezone: "Asia/Ho_Chi_Minh", owner_user_id: owner, onboarding, created_at: created, updated_at: daysAgo(3), version: 3 });
  push("projects",
    proj(P.academy, T.taki, "brd_taki", "TAKI Academy", "Đào tạo kinh doanh và ứng dụng AI cho chủ doanh nghiệp SME", "Website chính: khoá học, blog kiến thức, landing chương trình đào tạo.", U.lan, { step: "done", baseline_done: true, first_sprint_approved: true }),
    proj(P.remin, T.taki, "brd_remin", "REMIN", "Thiết bị ghi âm AI và ứng dụng", "Trang sản phẩm và hướng dẫn sử dụng máy ghi âm AI.", U.my, { step: "connections", baseline_done: false, missing: ["Kết nối CMS", "Định nghĩa lead đủ chuẩn"] }),
    proj(P.angia, T.taki, "brd_angia", "Nội thất An Gia (khách agency, hư cấu)", "Bán lẻ nội thất, showroom nhiều chi nhánh", "Dự án khách hàng do TAKI vận hành SEO; dữ liệu hư cấu để minh hoạ ecommerce và local.", U.lan, { step: "done", baseline_done: true }),
    proj(P.beta, T.beta, "brd_beta", "Beta Shop", "Thương mại điện tử", "Tenant tách biệt dùng để kiểm thử cách ly dữ liệu.", U.thanh, { step: "done" })
  );

  const site = (id: string, tenant: string, project: string, domain: string, cms: string, modules: string[], extra: Row = {}) =>
    ({ id, tenant_id: tenant, project_id: project, domain, verified: true, verification_method: "gsc_domain_property", cms_type: cms, timezone: "Asia/Ho_Chi_Minh", default_locale: "vi-VN", url_policy_version: "urlpol_v1", modules, status: "active", allowed_hosts: [domain], created_at: created, updated_at: daysAgo(2), version: 2, ...extra });
  push("sites",
    site(S.academy, T.taki, P.academy, DOMAIN.academy, "wordpress", ["content", "technical", "international", "ai_visibility", "experiments"]),
    site(S.remin, T.taki, P.remin, DOMAIN.remin, "none", ["content", "technical", "commerce"]),
    site(S.angia, T.taki, P.angia, DOMAIN.angia, "wordpress", ["content", "technical", "commerce", "local"]),
    site(S.beta, T.beta, P.beta, DOMAIN.beta, "shopify", ["content", "commerce"])
  );
  push("site_locales",
    { id: "loc_academy_vi", tenant_id: T.taki, site_id: S.academy, locale: "vi-VN", market: "Việt Nam", path_prefix: "/", currency: "VND", is_default: true, status: "active" },
    { id: "loc_academy_en", tenant_id: T.taki, site_id: S.academy, locale: "en-US", market: "Quốc tế (tiếng Anh)", path_prefix: "/en/", currency: "USD", is_default: false, status: "active" },
    { id: "loc_remin_vi", tenant_id: T.taki, site_id: S.remin, locale: "vi-VN", market: "Việt Nam", path_prefix: "/", currency: "VND", is_default: true, status: "active" },
    { id: "loc_angia_vi", tenant_id: T.taki, site_id: S.angia, locale: "vi-VN", market: "Việt Nam", path_prefix: "/", currency: "VND", is_default: true, status: "active" },
    { id: "loc_beta_vi", tenant_id: T.beta, site_id: S.beta, locale: "vi-VN", market: "Việt Nam", path_prefix: "/", currency: "VND", is_default: true, status: "active" }
  );

  // ---------- Kết nối + capability ----------
  const conn = (id: string, tenant: string, project: string, site: string | null, provider: string, label: string, status: string, extra: Row = {}) =>
    ({ id, tenant_id: tenant, project_id: project, site_id: site, provider, label, mode: "demo", account_ref: null, status, secret_ref: status === "not_connected" ? null : `vault://demo/${id}`, scopes: [], api_version: null, last_sync_at: hoursAgo(3), data_through: PERIOD.end, expected_lag_days: 2, completeness: "complete", last_error: null, limitations: [], created_at: created, updated_at: hoursAgo(3), version: 1, ...extra });
  push("connections",
    conn("con_gsc_academy", T.taki, P.academy, S.academy, "gsc", "Search Console · sc-domain:demo.taki.vn", "connected", { account_ref: "sc-domain:demo.taki.vn", scopes: ["webmasters.readonly"], api_version: "searchconsole v1", limitations: ["Query ẩn danh không trả về; tổng query nhỏ hơn tổng property", "Phân trang không bảo đảm có mọi hàng"] }),
    conn("con_gsc_academy_prefix", T.taki, P.academy, S.academy, "gsc", "Search Console · https://demo.taki.vn/ (URL-prefix)", "connected", { account_ref: "https://demo.taki.vn/", scopes: ["webmasters.readonly"], api_version: "searchconsole v1", limitations: ["Chồng lấn với Domain property, không cộng hai tổng"] }),
    conn("con_ga4_academy", T.taki, P.academy, S.academy, "ga4", "GA4 · properties/demo-academy", "connected", { account_ref: "properties/demo-academy", scopes: ["analytics.readonly"], api_version: "analyticsdata v1beta", limitations: ["Session GA4 khác clicks GSC; không nối người dùng"] }),
    conn("con_crm_academy", T.taki, P.academy, null, "crm", "CRM nội bộ (bản xuất định kỳ)", "connected", { account_ref: "crm-demo", completeness: "partial", limitations: ["Chỉ 62% lead có landing page để nối với phiên organic"] }),
    conn("con_wp_academy", T.taki, P.academy, S.academy, "wordpress", "WordPress · demo.taki.vn", "connected", { account_ref: "https://demo.taki.vn/wp-json", api_version: "wp/v2", data_through: null, limitations: ["Trường SEO của plugin chưa xác minh ghi được qua REST"] }),
    conn("con_serp_academy", T.taki, P.academy, null, "serp_provider", "SERP provider (mock)", "connected", { data_through: null, limitations: ["Provider minh hoạ; chưa chọn nhà cung cấp live"] }),
    conn("con_kw_academy", T.taki, P.academy, null, "keyword_provider", "Keyword provider (mock)", "connected", { data_through: null, limitations: ["Volume là ước tính của provider theo quốc gia/ngôn ngữ/kỳ"] }),
    conn("con_crux_academy", T.taki, P.academy, S.academy, "crux", "CrUX / PageSpeed Insights", "connected", { data_through: "2026-11-27", limitations: ["URL ít truy cập không có field data"] }),
    conn("con_indexnow_academy", T.taki, P.academy, S.academy, "indexnow", "IndexNow", "connected", { data_through: null, limitations: ["Nhận thông báo không có nghĩa đã crawl/index"] }),
    conn("con_bing_academy", T.taki, P.academy, S.academy, "bing_wmt", "Bing Webmaster Tools", "not_connected", { last_sync_at: null, data_through: null, completeness: "unknown" }),
    conn("con_ai_academy", T.taki, P.academy, null, "ai_visibility", "AI visibility sampler (model API, mock)", "connected", { data_through: null, limitations: ["Model API khác giao diện tìm kiếm AI của người dùng"] }),
    conn("con_gsc_remin", T.taki, P.remin, S.remin, "gsc", "Search Console · sc-domain:demo.remin.vn", "connected", { account_ref: "sc-domain:demo.remin.vn", data_through: "2026-11-25", completeness: "partial", last_sync_at: hoursAgo(2), limitations: ["Đồng bộ thành công nhưng dữ liệu mới tới 25/11"] }),
    conn("con_cms_remin", T.taki, P.remin, S.remin, "wordpress", "CMS chưa kết nối", "not_connected", { last_sync_at: null, data_through: null, completeness: "unknown" }),
    conn("con_gsc_angia", T.taki, P.angia, S.angia, "gsc", "Search Console · sc-domain:demo.noithatangia.vn", "expired", { account_ref: "sc-domain:demo.noithatangia.vn", data_through: "2026-11-20", last_sync_at: daysAgo(8), completeness: "incomplete", last_error: "Token hết hạn, cần cấp quyền lại" }),
    conn("con_wp_angia", T.taki, P.angia, S.angia, "wordpress", "WordPress · demo.noithatangia.vn", "expired", { data_through: null, last_sync_at: daysAgo(8), last_error: "Application password bị thu hồi" }),
    conn("con_catalog_angia", T.taki, P.angia, S.angia, "catalog_feed", "Catalog feed (CSV minh hoạ)", "connected", { data_through: "2026-11-28" }),
    conn("con_local_angia", T.taki, P.angia, S.angia, "local_profile", "Hồ sơ doanh nghiệp địa phương", "connected", { data_through: "2026-11-27", limitations: ["Gửi phản hồi review chưa hỗ trợ qua API: chỉ soạn nháp"] }),
    conn("con_gsc_beta", T.beta, P.beta, S.beta, "gsc", "Search Console · sc-domain:demo.beta-shop.vn", "connected", { account_ref: "sc-domain:demo.beta-shop.vn" })
  );
  const cap = (conn_id: string, tenant: string, capability: string, status: string, extra: Row = {}) => ({ id: `cap_${conn_id}_${capability.replace(/\W/g, "_")}`, tenant_id: tenant, connection_id: conn_id, capability, status, account_scope: null, api_version: null, documentation_ref: null, test_result: status === "unknown" ? "Chưa chạy contract test" : "Contract test demo đạt", note: null, checked_at: status === "unknown" ? null : hoursAgo(20), ...extra });
  push("capability_checks",
    cap("con_gsc_academy", T.taki, "search_analytics.read", "supported", { documentation_ref: "R03" }),
    cap("con_gsc_academy", T.taki, "url_inspection.read", "supported", { documentation_ref: "R04", note: "Trạng thái bản trong index, không phải live test" }),
    cap("con_gsc_academy", T.taki, "sitemaps.submit", "supported", { documentation_ref: "R03" }),
    cap("con_gsc_academy", T.taki, "ai_features_report.read", "unknown", { documentation_ref: "R10", note: "Giao diện có báo cáo không đồng nghĩa API đã có" }),
    cap("con_ga4_academy", T.taki, "run_report", "supported", { documentation_ref: "R06" }),
    cap("con_wp_academy", T.taki, "posts.create_draft", "supported", { documentation_ref: "R07" }),
    cap("con_wp_academy", T.taki, "posts.publish", "supported", { documentation_ref: "R07" }),
    cap("con_wp_academy", T.taki, "posts.schedule", "supported", { documentation_ref: "R07" }),
    cap("con_wp_academy", T.taki, "seo_plugin_fields.write", "unknown", { documentation_ref: "R07", note: "Plugin SEO chưa xác minh trường REST" }),
    cap("con_wp_academy", T.taki, "remote_marker.meta", "supported", { note: "Ghi marker vào post meta để đối soát sau timeout" }),
    cap("con_indexnow_academy", T.taki, "indexnow.submit", "supported", { documentation_ref: "R09" }),
    cap("con_ai_academy", T.taki, "model_api.sample", "supported"),
    cap("con_wp_angia", T.taki, "posts.publish", "degraded", { note: "Token hết hạn: mọi kế hoạch ghi phụ thuộc bị vô hiệu" }),
    cap("con_local_angia", T.taki, "review_reply.send", "unsupported", { note: "Chỉ soạn nháp; người có quyền tự gửi" }),
    cap("con_gsc_beta", T.beta, "search_analytics.read", "supported")
  );
  push("sync_jobs",
    { id: "syn_gsc_academy_1128", tenant_id: T.taki, connection_id: "con_gsc_academy", source: "gsc", partition_key: "property/2026-11-28", window_start: "2026-11-26", window_end: "2026-11-28", state: "succeeded", watermark: "2026-11-28", checkpoint: { page_token: null }, row_count: 3, checksum: sha("gsc-1128"), data_through: "2026-11-28", error: null, retry_after: null, job_id: null, started_at: hoursAgo(3), finished_at: hoursAgo(2.9), created_at: hoursAgo(3) },
    { id: "syn_ga4_academy_1128", tenant_id: T.taki, connection_id: "con_ga4_academy", source: "ga4", partition_key: "daily/2026-11-28", window_start: "2026-11-28", window_end: "2026-11-28", state: "succeeded", watermark: "2026-11-28", checkpoint: {}, row_count: 4, checksum: sha("ga4-1128"), data_through: "2026-11-28", error: null, retry_after: null, job_id: null, started_at: hoursAgo(3), finished_at: hoursAgo(2.95), created_at: hoursAgo(3) },
    { id: "syn_kw_academy_rl", tenant_id: T.taki, connection_id: "con_kw_academy", source: "keyword_provider", partition_key: "volumes/2026-11", window_start: null, window_end: null, state: "rate_limited", watermark: "batch_3", checkpoint: { batch: 3, of: 5 }, row_count: 120, checksum: null, data_through: null, error: "HTTP 429 Retry-After 3600", retry_after: at(DEMO_ANCHOR, 40), job_id: null, started_at: hoursAgo(1), finished_at: null, created_at: hoursAgo(1) },
    { id: "syn_ga4_academy_drift", tenant_id: T.taki, connection_id: "con_ga4_academy", source: "ga4", partition_key: "landing/2026-11-27", window_start: "2026-11-27", window_end: "2026-11-27", state: "quarantined", watermark: null, checkpoint: {}, row_count: 0, checksum: null, data_through: null, error: "Schema drift: metric 'conversions' không còn, xuất hiện 'keyEvents'", retry_after: null, job_id: null, started_at: hoursAgo(26), finished_at: hoursAgo(26), created_at: hoursAgo(26) },
    { id: "syn_gsc_remin", tenant_id: T.taki, connection_id: "con_gsc_remin", source: "gsc", partition_key: "property/2026-11-25", window_start: "2026-11-25", window_end: "2026-11-28", state: "succeeded", watermark: "2026-11-25", checkpoint: {}, row_count: 1, checksum: sha("remin"), data_through: "2026-11-25", error: null, retry_after: null, job_id: null, started_at: hoursAgo(2), finished_at: hoursAgo(2), created_at: hoursAgo(2) },
    { id: "syn_gsc_angia", tenant_id: T.taki, connection_id: "con_gsc_angia", source: "gsc", partition_key: "property/2026-11-21", window_start: "2026-11-21", window_end: "2026-11-28", state: "needs_reauth", watermark: "2026-11-20", checkpoint: {}, row_count: 0, checksum: null, data_through: "2026-11-20", error: "invalid_grant: token hết hạn", retry_after: null, job_id: null, started_at: daysAgo(1), finished_at: daysAgo(1), created_at: daysAgo(1) }
  );
  push("source_partitions",
    { id: "sp_gsc_academy_nov", tenant_id: T.taki, connection_id: "con_gsc_academy", source: "gsc", partition_key: "property/2026-11", revision: 2, row_count: 28, checksum: sha("gsc-nov-r2"), schema_hash: sha("gsc-schema-v1"), state: "active", data_through: "2026-11-28", note: "Revision 2: nguồn cập nhật 3 ngày cuối", ingested_at: hoursAgo(3) },
    { id: "sp_gsc_academy_nov_r1", tenant_id: T.taki, connection_id: "con_gsc_academy", source: "gsc", partition_key: "property/2026-11", revision: 1, row_count: 25, checksum: sha("gsc-nov-r1"), schema_hash: sha("gsc-schema-v1"), state: "superseded", data_through: "2026-11-25", note: null, ingested_at: daysAgo(3) },
    { id: "sp_ga4_landing_1127", tenant_id: T.taki, connection_id: "con_ga4_academy", source: "ga4", partition_key: "landing/2026-11-27", revision: 1, row_count: 0, checksum: sha("empty"), schema_hash: sha("ga4-schema-v2"), state: "quarantined", data_through: null, note: "Schema drift: metric đổi tên", ingested_at: hoursAgo(26) }
  );
  push("data_quality_checks",
    { id: "dq_1", tenant_id: T.taki, connection_id: "con_gsc_academy", check_type: "duplicate_key", status: "pass", detail: "Không có khoá trùng trong partition 2026-11", observed_at: hoursAgo(3) },
    { id: "dq_2", tenant_id: T.taki, connection_id: "con_gsc_academy_prefix", check_type: "overlap_property", status: "warn", detail: "URL-prefix property chồng lấn Domain property: dashboard dùng Domain property, không cộng", observed_at: hoursAgo(3) },
    { id: "dq_3", tenant_id: T.taki, connection_id: "con_ga4_academy", check_type: "schema_drift", status: "fail", detail: "Partition landing/2026-11-27 bị cách ly do đổi tên metric", observed_at: hoursAgo(26) },
    { id: "dq_4", tenant_id: T.taki, connection_id: "con_crm_academy", check_type: "missing_currency", status: "pass", detail: "Mọi đơn có currency", observed_at: hoursAgo(4) },
    { id: "dq_5", tenant_id: T.taki, connection_id: "con_gsc_remin", check_type: "late_data", status: "warn", detail: "Dữ liệu tới 25/11, trễ hơn kỳ vọng 2 ngày", observed_at: hoursAgo(2) },
    { id: "dq_6", tenant_id: T.taki, connection_id: "con_gsc_academy", check_type: "zero_spike", status: "pass", detail: "Không có ngày bằng 0 bất thường", observed_at: hoursAgo(3) }
  );

  // ---------- GSC facts ----------
  const cur = days(PERIOD.start, 28);
  const prev = days(PERIOD.prevStart, 28);
  const gsc = (site: string, tenant: string, property: string, ptype: string, date: string, agg: string, clicks: number, impressions: number, pos: number | null, q: string | null = null, page: string | null = null, id?: string) =>
    ({ id: id ?? `gsc_${site}_${ptype}_${agg}_${date}_${(q ?? "").slice(0, 8)}_${(page ?? "").slice(-12)}_${Math.floor(r() * 1e9)}`, tenant_id: tenant, site_id: site, property_id: property, property_type: ptype, date, search_type: "web", aggregation_type: agg, query: q, page, country: null, device: null, clicks, impressions, position_sum: pos === null ? null : Math.round(pos * impressions * 100) / 100, source_revision: 1, partition_id: null });
  const weekly = cur.map((d) => ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) ? 0.72 : 1.08));
  const cClicks = distribute(48_000, 28, r, 0.08, weekly);
  const cImpr = distribute(1_200_000, 28, r, 0.06, weekly);
  const pClicks = distribute(44_500, 28, r, 0.08, weekly);
  const pImpr = distribute(1_150_000, 28, r, 0.06, weekly);
  cur.forEach((d, i) => push("gsc_facts", gsc(S.academy, T.taki, "sc-domain:demo.taki.vn", "domain", d, "property", cClicks[i], cImpr[i], 14.2 + r() * 0.8, null, null, `gsc_ac_prop_${d}`)));
  prev.forEach((d, i) => push("gsc_facts", gsc(S.academy, T.taki, "sc-domain:demo.taki.vn", "domain", d, "property", pClicks[i], pImpr[i], 15.1 + r() * 0.8, null, null, `gsc_ac_prop_${d}`)));
  const uClicks = distribute(46_800, 28, r, 0.08, weekly);
  const uImpr = distribute(1_170_000, 28, r, 0.06, weekly);
  cur.forEach((d, i) => push("gsc_facts", gsc(S.academy, T.taki, "https://demo.taki.vn/", "url_prefix", d, "property", uClicks[i], uImpr[i], 14.3, null, null, `gsc_ac_prefix_${d}`)));

  // Page-level (top trang); tổng ~94% property. Có trang suy giảm để màn Refresh phát hiện.
  const pages: [string, number, number, number, number][] = [
    // path, clicks cur, clicks prev, impressions cur, avg pos
    ["/", 9800, 9200, 180000, 4.1],
    ["/khoa-hoc/ai-agent-cho-doanh-nghiep/", 6200, 5100, 140000, 6.3],
    ["/blog/lua-chon-ai-agent-phu-hop/", 4300, 2900, 98000, 7.8],
    ["/blog/crm-cho-doanh-nghiep-nho/", 3900, 3700, 91000, 8.4],
    ["/khoa-hoc/minh-tri-kinh-doanh/", 3500, 5400, 120000, 9.9],
    ["/blog/tu-dong-hoa-ban-hang-bang-ai/", 3100, 2600, 76000, 9.1],
    ["/blog/kpi-okr-cho-sme/", 2600, 3900, 69000, 11.2],
    ["/blog/prompt-cho-chu-doanh-nghiep/", 2400, 2200, 64000, 10.5],
    ["/blog/xay-he-thong-dai-ly/", 2050, 2100, 52000, 12.4],
    ["/blog/seo-cho-ai-search/", 1700, 900, 47000, 13.8],
    ["/su-kien/", 1350, 1500, 38000, 15.5],
    ["/blog/chot-sale-4-buoc/", 1180, 1900, 41000, 14.1],
    ["/en/ai-agent-for-sme/", 520, 310, 22000, 18.6],
    ["/gioi-thieu/", 480, 520, 15000, 6.0],
    ["/lien-he/", 420, 400, 9000, 3.2]
  ];
  for (const [path, cc, pc, ci, pos] of pages) {
    const url = `https://${DOMAIN.academy}${path}`;
    const dc = distribute(cc, 28, r, 0.15, weekly);
    const di = distribute(ci, 28, r, 0.1, weekly);
    const dp = distribute(pc, 28, r, 0.15, weekly);
    const dpi = distribute(Math.round(ci * (pc / Math.max(cc, 1)) * 0.95), 28, r, 0.1, weekly);
    cur.forEach((d, i) => push("gsc_facts", gsc(S.academy, T.taki, "sc-domain:demo.taki.vn", "domain", d, "page", dc[i], di[i], pos, null, url)));
    prev.forEach((d, i) => push("gsc_facts", gsc(S.academy, T.taki, "sc-domain:demo.taki.vn", "domain", d, "page", dp[i], dpi[i], pos + 0.6, null, url)));
  }
  // Query-level (đã ẩn danh một phần): tổng nhỏ hơn property (T019)
  const queries: [string, number, number, number][] = [
    ["taki academy", 7200, 61000, 1.4], ["khoá học ai agent", 3100, 52000, 5.8], ["ai agent là gì", 2500, 88000, 8.9], ["crm cho doanh nghiệp nhỏ", 2200, 47000, 7.1],
    ["chọn ai agent cho doanh nghiệp", 1900, 31000, 6.2], ["minh trí kinh doanh", 1700, 26000, 3.3], ["tự động hoá bán hàng", 1500, 39000, 10.4], ["kpi okr là gì", 1300, 45000, 12.8],
    ["prompt cho chủ doanh nghiệp", 1100, 23000, 9.7], ["xây hệ thống đại lý", 950, 21000, 11.9], ["seo ai search", 800, 19000, 14.6], ["cách chốt sale", 700, 30000, 16.2]
  ];
  for (const [q, cc, ci, pos] of queries) {
    const dc = distribute(cc, 28, r, 0.15, weekly);
    const di = distribute(ci, 28, r, 0.1, weekly);
    cur.forEach((d, i) => push("gsc_facts", gsc(S.academy, T.taki, "sc-domain:demo.taki.vn", "domain", d, "query", dc[i], di[i], pos, q, null)));
  }
  // REMIN (trễ: tới 25/11), An Gia (stale: tới 20/11), Beta
  days(PERIOD.start, 25).forEach((d) => push("gsc_facts", gsc(S.remin, T.taki, "sc-domain:demo.remin.vn", "domain", d, "property", 180 + Math.floor(r() * 60), 9000 + Math.floor(r() * 1500), 21.4, null, null, `gsc_remin_${d}`)));
  days(PERIOD.prevStart, 28).forEach((d) => push("gsc_facts", gsc(S.remin, T.taki, "sc-domain:demo.remin.vn", "domain", d, "property", 160 + Math.floor(r() * 60), 8600 + Math.floor(r() * 1500), 22.0, null, null, `gsc_remin_${d}`)));
  days(PERIOD.start, 20).forEach((d) => push("gsc_facts", gsc(S.angia, T.taki, "sc-domain:demo.noithatangia.vn", "domain", d, "property", 640 + Math.floor(r() * 120), 31000 + Math.floor(r() * 4000), 12.7, null, null, `gsc_angia_${d}`)));
  days(PERIOD.prevStart, 28).forEach((d) => push("gsc_facts", gsc(S.angia, T.taki, "sc-domain:demo.noithatangia.vn", "domain", d, "property", 600 + Math.floor(r() * 120), 30000 + Math.floor(r() * 4000), 13.1, null, null, `gsc_angia_${d}`)));
  cur.forEach((d) => push("gsc_facts", gsc(S.beta, T.beta, "sc-domain:demo.beta-shop.vn", "domain", d, "property", 300, 12000, 18, null, null, `gsc_beta_${d}`)));

  // ---------- GA4 ----------
  const ga = (site: string, tenant: string, date: string, ch: string, sessions: number, landing: string | null = null) =>
    ({ id: `ga4_${site}_${date}_${ch.replace(/\W/g, "")}_${(landing ?? "").slice(-14)}`, tenant_id: tenant, site_id: site, property_id: "properties/demo-academy", date, channel_group: ch, landing_page: landing, sessions, engaged_sessions: Math.round(sessions * 0.58), key_events: Math.round(sessions * 0.012), definition_version: "ga4_channel_v1", report_spec_hash: sha({ dims: ["date", "sessionDefaultChannelGroup"], metrics: ["sessions"] }), sampling: null });
  const orgCur = distribute(42_000, 28, r, 0.08, weekly);
  const orgPrev = distribute(39_800, 28, r, 0.08, weekly);
  cur.forEach((d, i) => {
    push("ga4_facts", ga(S.academy, T.taki, d, "Organic Search", orgCur[i]));
    push("ga4_facts", ga(S.academy, T.taki, d, "Paid Social", 600 + Math.floor(r() * 200)));
    push("ga4_facts", ga(S.academy, T.taki, d, "Direct", 420 + Math.floor(r() * 120)));
    push("ga4_facts", ga(S.academy, T.taki, d, "Referral", 90 + Math.floor(r() * 40)));
  });
  prev.forEach((d, i) => push("ga4_facts", ga(S.academy, T.taki, d, "Organic Search", orgPrev[i])));

  // ---------- CRM: 400 lead hợp lệ (320 đủ chuẩn) + 15 spam/trùng + 150 lead paid ----------
  const landingPages = pages.slice(0, 10).map(([p]) => `https://${DOMAIN.academy}${p}`);
  let leadNo = 0;
  const lead = (status: string, channel: string, date: string, landing: string | null) => {
    leadNo++;
    return { id: `lead_${pad(leadNo, 4)}`, tenant_id: T.taki, project_id: P.academy, site_id: S.academy, external_id: `CRM-L${pad(leadNo, 5)}`, created_date: date, cohort_month: date.slice(0, 7), source_channel: channel, landing_page: landing, status, email_hash: sha(`lead${leadNo}@example.com`).slice(0, 24), consent: true, revision: 1 };
  };
  for (let i = 0; i < 400; i++) push("crm_leads", lead(i < 320 ? "qualified" : "valid", "organic_search", cur[i % 28], i % 8 < 5 ? landingPages[i % 10] : null));
  for (let i = 0; i < 15; i++) push("crm_leads", lead(i < 9 ? "duplicate" : "spam", "organic_search", cur[(i * 3) % 28], null));
  for (let i = 0; i < 150; i++) push("crm_leads", lead(i < 90 ? "qualified" : "valid", "paid_social", cur[i % 28], null));
  // identity link một phần
  for (let i = 1; i <= 400; i++) if (i % 8 < 5) push("identity_links", { id: `idl_${pad(i, 4)}`, tenant_id: T.taki, project_id: P.academy, lead_external_id: `CRM-L${pad(i, 5)}`, session_key: null, landing_page: landingPages[(i - 1) % 10], match_method: "form_landing_page", confidence: "medium", created_at: hoursAgo(4) });

  // Đơn hàng: 80 xác nhận organic (480 triệu), 1 hoàn tiền sau kỳ, 25 paid, 1 đơn credit xung đột
  let orderNo = 0;
  const amounts = [...Array(40).fill(4_500_000), ...Array(30).fill(6_000_000), ...Array(10).fill(12_000_000)];
  const order = (lead_external_id: string | null, gross: number, status: string, date: string, extra: Row = {}) => {
    orderNo++;
    return { id: `ord_${pad(orderNo, 4)}`, tenant_id: T.taki, project_id: P.academy, external_id: `CRM-O${pad(orderNo, 5)}`, lead_external_id, customer_external_id: `CUS-${pad(orderNo + 300, 5)}`, order_date: date, currency: "VND", gross_minor: gross, discount_minor: 0, refunded_minor: 0, status, is_new_customer: orderNo % 9 !== 0, revision: 1, is_current: true, updated_at: hoursAgo(4), ...extra };
  };
  const credit = (ord: string, channel: string, c: number, landing: string | null = null) => ({ id: `cr_${ord}_${channel}`, tenant_id: T.taki, project_id: P.academy, order_external_id: ord, model_version: ATTRIBUTION_MODEL, touch_id: `touch_${ord}_${channel}`, channel, landing_page: landing, credit: c, created_at: hoursAgo(4) });
  amounts.forEach((amt, i) => {
    const o = order(`CRM-L${pad(i + 1, 5)}`, amt, "confirmed", cur[(i * 2) % 28]);
    push("crm_orders", o);
    push("attribution_credits", credit(String(o.external_id), "organic_search", 1, landingPages[i % 10]));
  });
  // Đơn hoàn tiền: revision 1 xác nhận (lịch sử), revision 2 hoàn tiền (hiện hành)
  orderNo++;
  const refundExt = `CRM-O${pad(orderNo, 5)}`;
  push("crm_orders",
    { id: "ord_refund_r1", tenant_id: T.taki, project_id: P.academy, external_id: refundExt, lead_external_id: "CRM-L00081", customer_external_id: "CUS-90001", order_date: "2026-11-12", currency: "VND", gross_minor: 6_000_000, discount_minor: 0, refunded_minor: 0, status: "confirmed", is_new_customer: true, revision: 1, is_current: false, updated_at: daysAgo(17) },
    { id: "ord_refund_r2", tenant_id: T.taki, project_id: P.academy, external_id: refundExt, lead_external_id: "CRM-L00081", customer_external_id: "CUS-90001", order_date: "2026-11-12", currency: "VND", gross_minor: 6_000_000, discount_minor: 0, refunded_minor: 6_000_000, status: "refunded", is_new_customer: true, revision: 2, is_current: true, updated_at: daysAgo(1) }
  );
  push("attribution_credits", credit(refundExt, "organic_search", 1, landingPages[0]));
  for (let i = 0; i < 25; i++) {
    const o = order(`CRM-L${pad(416 + i, 5)}`, 5_000_000, "confirmed", cur[(i * 3) % 28]);
    push("crm_orders", o);
    if (i === 0) {
      // Xung đột: tổng credit 1,2 > 1 → bị loại khỏi tổng và báo (T024)
      push("attribution_credits", credit(String(o.external_id), "organic_search", 0.5), credit(String(o.external_id), "paid_social", 0.7));
    } else push("attribution_credits", credit(String(o.external_id), "paid_social", 1));
  }

  push("seo_costs",
    { id: "cost_content", tenant_id: T.taki, project_id: P.academy, period_month: PERIOD.month, category: "content", amount_minor: 40_000_000, currency: "VND", allocation_basis: "Hoá đơn cộng tác viên viết + biên tập", note: null },
    { id: "cost_personnel", tenant_id: T.taki, project_id: P.academy, period_month: PERIOD.month, category: "personnel", amount_minor: 30_000_000, currency: "VND", allocation_basis: "50% thời gian SEO Lead + Technical SEO", note: null },
    { id: "cost_tools", tenant_id: T.taki, project_id: P.academy, period_month: PERIOD.month, category: "tools", amount_minor: 12_000_000, currency: "VND", allocation_basis: "Phí công cụ phân bổ theo số site", note: null },
    { id: "cost_llm", tenant_id: T.taki, project_id: P.academy, period_month: PERIOD.month, category: "llm", amount_minor: 8_000_000, currency: "VND", allocation_basis: "Usage thực tế đã settle", note: null },
    { id: "cost_usd_tool", tenant_id: T.taki, project_id: P.academy, period_month: PERIOD.month, category: "tools", amount_minor: 4_900, currency: "USD", allocation_basis: "Gói provider tính USD (không cộng thẳng vào VND)", note: "Khác currency: tách riêng" }
  );

  // ---------- Policy, ngân sách, freeze ----------
  push("automation_policies",
    { id: "pol_academy_v3", tenant_id: T.taki, project_id: P.academy, site_id: S.academy, name: "Xuất bản có duyệt · TAKI Academy", autonomy_level: "reviewed_publish", allow_operations: ["content.create", "content.update", "content.schedule", "links.patch", "schema.patch"], allowed_paths: ["/blog/*", "/khoa-hoc/*", "/en/*"], blocked_paths: ["/gio-hang*", "/tai-khoan*", "/thanh-toan*", "/wp-admin*"], max_changed_urls_per_day: 20, monthly_ai_budget_minor: 10_000_000, currency: "VND", required_approver_roles: ["seo_lead", "owner"], two_person_rule: true, state: "active", version: 3, proposed_by: U.lan, proposed_by_type: "user", reviewed_by: U.bao, activated_by: U.bao, activated_at: daysAgo(20), supersedes_id: null, created_at: daysAgo(60), updated_at: daysAgo(20) },
    { id: "pol_academy_v4_agent", tenant_id: T.taki, project_id: P.academy, site_id: S.academy, name: "Đề xuất của A12: nới hạn mức link nội bộ", autonomy_level: "reviewed_publish", allow_operations: ["content.create", "content.update", "content.schedule", "links.patch", "schema.patch"], allowed_paths: ["/blog/*", "/khoa-hoc/*", "/en/*"], blocked_paths: ["/gio-hang*", "/tai-khoan*", "/thanh-toan*", "/wp-admin*"], max_changed_urls_per_day: 60, monthly_ai_budget_minor: 15_000_000, currency: "VND", required_approver_roles: ["seo_lead", "owner"], two_person_rule: true, state: "draft", version: 1, proposed_by: U.agent, proposed_by_type: "agent", reviewed_by: null, activated_by: null, activated_at: null, supersedes_id: "pol_academy_v3", created_at: daysAgo(1), updated_at: daysAgo(1) },
    { id: "pol_angia_v1", tenant_id: T.taki, project_id: P.angia, site_id: S.angia, name: "Chỉ nháp · An Gia", autonomy_level: "draft", allow_operations: ["content.create"], allowed_paths: ["/blog/*"], blocked_paths: ["/gio-hang*"], max_changed_urls_per_day: 5, monthly_ai_budget_minor: 3_000_000, currency: "VND", required_approver_roles: ["seo_lead"], two_person_rule: false, state: "active", version: 1, proposed_by: U.lan, proposed_by_type: "user", reviewed_by: U.bao, activated_by: U.bao, activated_at: daysAgo(40), supersedes_id: null, created_at: daysAgo(45), updated_at: daysAgo(40) }
  );
  push("policy_revisions", { id: "polrev_academy_3", tenant_id: T.taki, policy_id: "pol_academy_v3", version: 3, snapshot: { max_changed_urls_per_day: 20, monthly_ai_budget_minor: 10_000_000 }, author_id: U.lan, note: "Giảm hạn mức sau sự cố link nội bộ tháng 10", created_at: daysAgo(20) });
  const budget = (cat: string, cap: number, settled: number, reserved: number, forecast: number) => ({ id: `bud_academy_${cat}`, tenant_id: T.taki, project_id: P.academy, category: cat, period_month: PERIOD.month, cap_minor: cap, currency: "VND", settled_minor: settled, reserved_minor: reserved, forecast_minor: forecast, forecast_confidence: "medium", version: 1 });
  push("budgets", budget("llm", 10_000_000, 6_200_000, 800_000, 8_900_000), budget("serp", 3_000_000, 1_900_000, 150_000, 2_600_000), budget("crawl", 2_000_000, 600_000, 0, 900_000), budget("ai_visibility", 2_000_000, 1_150_000, 0, 1_700_000), budget("keyword", 2_500_000, 2_380_000, 100_000, 2_500_000));
  push("budget_reservations",
    { id: "res_llm_brief", tenant_id: T.taki, budget_id: "bud_academy_llm", job_id: null, purpose: "A06 tạo brief 'Đo hiệu quả AI Agent'", estimated_minor: 300_000, reserved_minor: 300_000, actual_minor: null, state: "reserved", release_reason: null, created_at: hoursAgo(1), settled_at: null },
    { id: "res_llm_refresh", tenant_id: T.taki, budget_id: "bud_academy_llm", job_id: null, purpose: "A07 làm mới 3 bài", estimated_minor: 500_000, reserved_minor: 500_000, actual_minor: null, state: "reserved", release_reason: null, created_at: hoursAgo(2), settled_at: null },
    { id: "res_serp_done", tenant_id: T.taki, budget_id: "bud_academy_serp", job_id: null, purpose: "SERP 40 truy vấn ưu tiên", estimated_minor: 200_000, reserved_minor: 200_000, actual_minor: 170_000, state: "settled", release_reason: "Dùng ít hơn ước tính: hoàn 30.000 đ", created_at: daysAgo(2), settled_at: daysAgo(2) }
  );

  // ---------- Agent ----------
  const AGENTS: [string, string, string, string, string, string[]][] = [
    ["A01", "SEO Orchestrator", "Lập DAG công việc, owner, ưu tiên, phụ thuộc", "KPI, backlog, capability, capacity", "Không publish, không cấp quyền", ["read_state", "create_task"]],
    ["A02", "Industry Knowledge", "Tri thức có nguồn, phát hiện mâu thuẫn, câu hỏi thiếu", "Nguồn doanh nghiệp, Q&A chuyên gia, glossary", "Không tự xác minh claim của chính nó", ["retrieve_scoped", "create_claim_draft"]],
    ["A03", "Research & SERP", "Từ khoá, intent, quan sát SERP", "Seed, GSC, provider, thị trường", "Research API có budget/license; không scrape ngoài phạm vi", ["keyword_provider", "serp_provider", "read_gsc"]],
    ["A04", "Strategy & Topic", "Topic map, URL map, cơ hội, roadmap", "Research, business fit, capacity, URL inventory", "Gộp/xoá URL chỉ là đề xuất", ["read_state", "create_opportunity"]],
    ["A05", "Technical Auditor", "Issue có evidence, severity, cách khắc phục", "Crawl, render, inspection, performance", "Không tự sửa robots/canonical/redirect", ["crawl_read", "inspect_read"]],
    ["A06", "Content Architect", "Brief, outline, giá trị riêng, CTA, tiêu chí hoàn thành", "Intent, topic, persona, evidence", "Yêu cầu chuyên gia khi thiếu nguồn", ["retrieve_scoped", "create_brief_draft"]],
    ["A07", "Writer & Refresher", "Content patch theo block, citation, metadata nháp", "Brief đã duyệt, source revisions, brand rules", "Không giả tác giả hay trải nghiệm", ["retrieve_scoped", "propose_patch"]],
    ["A08", "Editorial & Fact QA", "Blocker, cảnh báo, báo cáo review", "Revision, claims, rights, policy", "Không tự duyệt nội dung rủi ro của writer", ["validate_content"]],
    ["A09", "Link & Schema", "Đề xuất link nội bộ và schema nháp", "URL graph, ngữ cảnh, dữ kiện hiển thị", "Chỉ proposal; ghi qua gateway", ["read_graph", "propose_links", "propose_schema"]],
    ["A10", "Publisher", "Kết quả remote, trạng thái đã xác minh, bằng chứng đối soát", "Changeset đã duyệt, capability, remote revision", "Chỉ gateway credential; không đổi nội dung đã duyệt", ["gateway_execute"]],
    ["A11", "Analyst & AI Visibility", "Chỉ số, giả thuyết, báo cáo, phân tích thử nghiệm", "Snapshot nguồn, rank, mẫu AI, CRM", "Read-only, tính số bằng code; không suy nhân quả thiếu chứng cứ", ["read_metrics", "ai_sample"]],
    ["A12", "Learning & Policy Evaluator", "Bài học ứng viên, ca hồi quy, đề xuất policy", "Kết quả thử nghiệm, QA, sự cố", "Không kích hoạt policy; cần reviewer", ["read_state", "propose_lesson", "propose_policy"]]
  ];
  for (const tn of [T.taki, T.beta]) {
    for (const [code, name, outputs, inputs, limits, tools] of AGENTS) {
      push("agent_definitions", { id: `agd_${tn}_${code}`, tenant_id: tn, code, name, mission: outputs, inputs, outputs, limits, tool_allowlist: tools, prompt_version: `${code.toLowerCase()}-prompt-v2`, model: "demo-deterministic", cost_limit_minor: code === "A07" ? 400_000 : 150_000, time_limit_s: 300, status: code === "A08" ? "regression_required" : "active", eval_status: { golden_set: code === "A08" ? "Cần chạy lại hồi quy sau đổi prompt" : "Đạt bộ vàng gần nhất", last_run: daysAgo(5) } });
    }
  }

  // ---------- Cảnh báo ----------
  const alert = (id: string, project: string, site: string | null, kind: string, severity: string, title: string, detail: string, source: string, link: string, firstSeenH: number) =>
    ({ id, tenant_id: T.taki, project_id: project, site_id: site, kind, severity, title, detail, source, dedupe_key: `${kind}:${site ?? project}`, status: "open", owner_user_id: null, evidence: {}, link, first_seen: hoursAgo(firstSeenH), last_seen: hoursAgo(0.5) });
  push("alerts",
    alert("alr_publish_unknown", P.academy, S.academy, "publish_unknown", "high", "Lệnh xuất bản chưa rõ kết quả", "CMS timeout sau khi gửi bài 'Tự động hoá bán hàng bằng AI'. Đang đối soát, không gửi lại mù.", "publish_gateway", "/publishing/cs_publish_timeout", 3),
    alert("alr_claim_revoked", P.academy, S.academy, "claim_revoked", "high", "Nguồn bị thu hồi ảnh hưởng 2 nội dung", "Tài liệu 'Chính sách học lại 2025' bị thu hồi; claim phụ thuộc đã bị chặn xuất bản mới.", "knowledge", "/knowledge/claims", 30),
    alert("alr_ga4_drift", P.academy, S.academy, "schema_drift", "medium", "GA4 đổi tên metric, partition bị cách ly", "Partition landing/2026-11-27 cách ly chờ cập nhật mapping.", "ga4", "/connections", 26),
    alert("alr_kw_rate", P.academy, null, "rate_limited", "low", "Keyword provider giới hạn tần suất", "Giữ checkpoint batch 3/5, thử lại sau Retry-After.", "keyword_provider", "/connections", 1),
    alert("alr_budget_kw", P.academy, null, "budget_threshold", "medium", "Ngân sách keyword đã dùng 95%", "Đã settle 2,38/2,5 triệu; job mới phải giảm phạm vi hoặc chờ người có quyền tăng hạn mức.", "budget", "/policies", 5),
    alert("alr_remin_late", P.remin, S.remin, "data_delayed", "medium", "Dữ liệu GSC REMIN trễ", "Đồng bộ thành công nhưng data_through là 25/11.", "gsc", "/connections", 2),
    alert("alr_angia_token", P.angia, S.angia, "connection_expired", "high", "Token GSC và WordPress của An Gia hết hạn", "Snapshot cũ gắn nhãn stale; kế hoạch ghi phụ thuộc đã bị vô hiệu.", "connections", "/connections", 190)
  );
  push("incidents", { id: "inc_links_oct", tenant_id: T.taki, project_id: P.academy, severity: "sev3", title: "Batch link nội bộ chèn sai anchor trên 14 bài", status: "resolved", owner_user_id: U.minh, affected_scope: { urls: 14, site_id: S.academy }, timeline: [{ at: daysAgo(30), note: "Phát hiện qua kiểm tra sau render" }, { at: daysAgo(30), note: "Freeze links.patch" }, { at: daysAgo(29), note: "Changeset khôi phục 14 bài" }, { at: daysAgo(25), note: "Giảm hạn mức xuống 20 URL/ngày" }], opened_at: daysAgo(30), resolved_at: daysAgo(25) });
  push("annotations",
    { id: "ann_1", tenant_id: T.taki, project_id: P.academy, site_id: S.academy, date: "2026-11-12", kind: "release", title: "Đổi template trang khoá học", created_by: U.duc },
    { id: "ann_2", tenant_id: T.taki, project_id: P.academy, site_id: S.academy, date: "2026-11-05", kind: "algorithm_update", title: "Cập nhật thuật toán (ghi nhận từ thông báo công khai)", created_by: U.lan },
    { id: "ann_3", tenant_id: T.taki, project_id: P.academy, site_id: S.academy, date: "2026-11-20", kind: "tracking_change", title: "GA4 đổi cấu hình key event", created_by: U.linh }
  );
  push("audit_events",
    { id: "aud_seed_1", tenant_id: T.taki, project_id: P.academy, actor_id: U.bao, actor_name: "Trần Quốc Bảo", actor_type: "user", action: "policy.activate", object_type: "automation_policy", object_id: "pol_academy_v3", summary: "Kích hoạt policy v3 (giảm hạn mức 20 URL/ngày)", before_redacted: { max_changed_urls_per_day: 40 }, after_redacted: { max_changed_urls_per_day: 20 }, trace_id: "trc_seed_1", occurred_at: daysAgo(20) },
    { id: "aud_seed_2", tenant_id: T.taki, project_id: P.academy, actor_id: U.ha, actor_name: "Mai Thanh Hà", actor_type: "user", action: "member.scope_change", object_type: "membership", object_id: "mem_huy", summary: "Giới hạn agency viewer chỉ dự án An Gia", before_redacted: null, after_redacted: { project_ids: [P.angia] }, trace_id: "trc_seed_2", occurred_at: daysAgo(15) }
  );

  // ---------- Mục tiêu và năng lực ----------
  const goal = (id: string, key: string, label: string, unit: string, baseline: number | null, target: number, status: string, assumptions: string[]) =>
    ({ id, tenant_id: T.taki, project_id: P.academy, metric_key: key, label, unit, baseline, target, period_start: "2026-10-01", period_end: "2027-03-31", assumptions, dependencies: [], status, created_by: U.lan, approved_by: status === "approved" ? U.bao : null, approved_at: status === "approved" ? daysAgo(50) : null, version: status === "approved" ? 2 : 1, created_at: daysAgo(55), updated_at: daysAgo(50) });
  push("goals",
    goal("goal_qualified", "qualified_leads_monthly", "Lead đủ chuẩn từ organic mỗi tháng", "lead", 290, 450, "approved", ["Định nghĩa lead đủ chuẩn theo CRM bản 2026-09", "Sales phản hồi lead trong 24 giờ"]),
    goal("goal_revenue", "attributed_net_revenue_monthly", "Doanh thu thuần phân bổ cho SEO mỗi tháng", "VND", 420_000_000, 650_000_000, "approved", ["Mô hình demo_last_non_direct_v1", "Không phải doanh thu gia tăng"]),
    goal("goal_clicks", "gsc_clicks_monthly", "Clicks GSC (Domain property) mỗi 28 ngày", "click", 44_500, 60_000, "approved", ["Không tính brand query riêng"]),
    goal("goal_published", "quality_pages_published", "Bài đạt cổng chất lượng được đăng mỗi tháng", "bài", 6, 10, "draft", ["Expert duyệt tối đa 8 giờ/tháng là bottleneck"])
  );
  const capRow = (role: string, hours: number) => ({ id: `cap_academy_${role}`, tenant_id: T.taki, project_id: P.academy, month: PERIOD.month, role, hours_capacity: hours, note: null });
  push("capacity_plans", capRow("writer", 120), capRow("editor", 40), capRow("expert", 8), capRow("technical", 60), capRow("developer", 24), capRow("publisher", 16));

  return t;
}
