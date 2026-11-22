/**
 * Fixtures bổ sung của nhóm màn G5 (xem docs/DEV_GUIDE.md). Chỉ nhóm G5 sửa file này.
 * Trả về các dòng cần chèn thêm theo bảng; extraOrder liệt kê bảng mới do migration 055_g5.sql tạo.
 *
 * Toàn bộ là dữ liệu minh hoạ: Nội thất An Gia là khách hư cấu; địa chỉ, số điện thoại, review, backlink,
 * domain đối tác đều là ví dụ (đuôi .example.vn hoặc ghi "minh hoạ"). REMIN chưa nối nguồn catalog chính thức
 * nên giá để null (không bịa giá).
 */
import { DOMAIN, P, PERIOD, S, T, U } from "../core";
import { daysAgo, hoursAgo, type Row } from "../util";

export const extraOrder: string[] = ["locale_validations", "facet_policies", "nap_observations", "local_proposals", "ai_referral_observations"];

const tn = T.taki;
const ac = (path: string) => `https://${DOMAIN.academy}${path}`;
const ag = (path: string) => `https://${DOMAIN.angia}${path}`;
const rm = (path: string) => `https://${DOMAIN.remin}${path}`;
const json = (v: unknown) => JSON.stringify(v);

export function tables(): Record<string, Row[]> {
  const t: Record<string, Row[]> = {};
  const push = (name: string, ...rows: Row[]) => { (t[name] ??= []).push(...rows); };

  // ---------- S29: cặp hreflang của Academy (vi-VN + en-US) ----------
  const alt = (...xs: [string, string][]) => json(xs.map(([hreflang, href]) => ({ hreflang, href })));
  const lp = (id: string, group_key: string, group_label: string, locale: string, path: string, alternates: string, translation_status: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, site_id: S.academy, group_key, group_label, locale, url: ac(path), http_status: 200, canonical: ac(path), alternates, translation_status, reviewer_user_id: null, glossary_ok: null, currency_ok: null, cta_localized: null, examples_ok: null, review_note: null, reviewed_at: null, updated_at: daysAgo(1.06), version: 1, ...extra });
  push("locale_pairs",
    // Bài AI Agent: bản en-US không trỏ ngược bản vi-VN (khớp issue iss_hreflang)
    lp("lp_ai_vi", "grp_ai_agent", "Bài chọn AI Agent", "vi-VN", "/blog/lua-chon-ai-agent-phu-hop/", alt(["vi-VN", ac("/blog/lua-chon-ai-agent-phu-hop/")], ["en-US", ac("/en/ai-agent-for-sme/")], ["x-default", ac("/blog/lua-chon-ai-agent-phu-hop/")]), "source"),
    lp("lp_ai_en", "grp_ai_agent", "Bài chọn AI Agent", "en-US", "/en/ai-agent-for-sme/", alt(["en-US", ac("/en/ai-agent-for-sme/")]), "in_review", { reviewer_user_id: U.hoa, glossary_ok: true, currency_ok: null, cta_localized: false, examples_ok: null, review_note: "CTA còn dịch máy: 'Đăng ký tư vấn' chưa phù hợp người đọc quốc tế" }),
    // Landing khoá học: cặp ổn (reciprocal, self-reference, x-default, canonical, HTTP 200)
    lp("lp_course_vi", "grp_course_ai", "Landing khoá học AI Agent", "vi-VN", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", alt(["vi-VN", ac("/khoa-hoc/ai-agent-cho-doanh-nghiep/")], ["en-US", ac("/en/courses/ai-agent-for-business/")], ["x-default", ac("/khoa-hoc/ai-agent-cho-doanh-nghiep/")]), "source"),
    lp("lp_course_en", "grp_course_ai", "Landing khoá học AI Agent", "en-US", "/en/courses/ai-agent-for-business/", alt(["en-US", ac("/en/courses/ai-agent-for-business/")], ["vi-VN", ac("/khoa-hoc/ai-agent-cho-doanh-nghiep/")], ["x-default", ac("/khoa-hoc/ai-agent-cho-doanh-nghiep/")]), "approved", { reviewer_user_id: U.lan, glossary_ok: true, currency_ok: true, cta_localized: true, examples_ok: true, reviewed_at: daysAgo(12), review_note: "Giá hiển thị theo USD có ghi chú tỷ giá tham khảo; ví dụ đổi sang doanh nghiệp quốc tế" }),
    // Bài CRM: hreflang ổn nhưng bản dịch đã cũ hơn bản gốc
    lp("lp_crm_vi", "grp_crm", "Bài CRM cho SME", "vi-VN", "/blog/crm-cho-doanh-nghiep-nho/", alt(["vi-VN", ac("/blog/crm-cho-doanh-nghiep-nho/")], ["en-US", ac("/en/crm-for-small-teams/")], ["x-default", ac("/blog/crm-cho-doanh-nghiep-nho/")]), "source", { updated_at: daysAgo(9) }),
    lp("lp_crm_en", "grp_crm", "Bài CRM cho SME", "en-US", "/en/crm-for-small-teams/", alt(["en-US", ac("/en/crm-for-small-teams/")], ["vi-VN", ac("/blog/crm-cho-doanh-nghiep-nho/")], ["x-default", ac("/blog/crm-cho-doanh-nghiep-nho/")]), "outdated", { reviewer_user_id: U.thu, glossary_ok: true, currency_ok: true, cta_localized: true, examples_ok: false, updated_at: daysAgo(30), review_note: "Bản gốc vi-VN cập nhật bảng so sánh ngày 20/11; bản en-US chưa cập nhật" }),
    // Trang tư vấn: bản en-US trả 404 (URL locale lỗi)
    lp("lp_consult_vi", "grp_consult", "Trang đăng ký tư vấn", "vi-VN", "/tu-van/", alt(["vi-VN", ac("/tu-van/")], ["en-US", ac("/en/consultation/")], ["x-default", ac("/tu-van/")]), "source"),
    lp("lp_consult_en", "grp_consult", "Trang đăng ký tư vấn", "en-US", "/en/consultation/", alt(["en-US", ac("/en/consultation/")], ["vi-VN", ac("/tu-van/")], ["x-default", ac("/tu-van/")]), "machine_draft", { http_status: 404 })
  );
  push("locale_validations", { id: "lv_academy_1127", tenant_id: tn, site_id: S.academy, pairs_checked: 8, issues: json([{ url: ac("/blog/lua-chon-ai-agent-phu-hop/"), issue: `Không reciprocal: ${ac("/en/ai-agent-for-sme/")} không trỏ ngược`, severity: "high" }]), basis: "Quan sát crawl crw_academy_1127 (HTTP status, canonical, thẻ hreflang)", checked_by: U.minh, checked_at: daysAgo(1.05) });

  // ---------- S30: catalog An Gia (nội thất hư cấu) và REMIN (máy ghi âm minh hoạ, chưa có nguồn giá chính thức) ----------
  const feed = "Catalog feed (CSV minh hoạ) · con_catalog_angia";
  const prod = (id: string, sku: string, name: string, path: string, category: string, price: number | null, sale: number | null, availability: string, variants: number, has_image: boolean, unique_content: boolean, missing_specs: string[], specs: Record<string, string>, extra: Row = {}) =>
    ({ id, tenant_id: tn, site_id: S.angia, sku, name, url: ag(path), category, price_minor: price, sale_price_minor: sale, currency: "VND", availability, variants, has_image, unique_content, missing_specs, feed_source: feed, source_updated_at: hoursAgo(20), source_version: "feed_2026-11-28", template_version: "pdp_v1", specs: json(specs), ...extra });
  push("product_snapshots",
    prod("prd_ag_sofa_hami", "AG-SOFA-01", "Sofa vải 3 chỗ Hà Mi", "/sofa/sofa-vai-3-cho-ha-mi/", "Phòng khách/Sofa", 12_900_000, null, "in_stock", 3, true, true, [], { "Kích thước": "210 x 90 x 85 cm", "Chất liệu": "Khung gỗ sồi, vải bố", "Màu": "Be, xám, xanh rêu", "Bảo hành": "24 tháng" }, { template_version: "pdp_v2" }),
    prod("prd_ag_sofa_thanhda", "AG-SOFA-02", "Sofa góc chữ L Thanh Đa", "/sofa/sofa-goc-chu-l-thanh-da/", "Phòng khách/Sofa", 18_500_000, 16_900_000, "in_stock", 2, true, true, [], { "Kích thước": "280 x 180 x 85 cm", "Chất liệu": "Khung gỗ dầu, da công nghiệp", "Khuyến mại": "Tới 31/12/2026 theo feed", "Bảo hành": "24 tháng" }, { template_version: "pdp_v2" }),
    prod("prd_ag_ban_mocan", "AG-BAN-01", "Bàn ăn gỗ sồi 6 ghế Mộc An", "/ban-an/ban-an-go-soi-6-ghe-moc-an/", "Phòng ăn/Bàn ăn", 15_800_000, null, "out_of_stock", 1, true, true, [], { "Kích thước": "160 x 90 x 75 cm", "Chất liệu": "Gỗ sồi tự nhiên", "Số ghế": "6", "Bảo hành": "36 tháng" }),
    prod("prd_ag_bantra_vanmay", "AG-BAN-02", "Bàn trà mặt đá Vân Mây", "/ban-tra/ban-tra-mat-da-van-may/", "Phòng khách/Bàn trà", 4_200_000, null, "in_stock", 1, false, false, [], { "Kích thước": "100 x 60 x 45 cm", "Chất liệu": "Mặt đá ceramic, chân thép sơn tĩnh điện" }),
    prod("prd_ag_giuong_annhien", "AG-GIUONG-01", "Giường gỗ óc chó An Nhiên", "/giuong/giuong-go-oc-cho-an-nhien/", "Phòng ngủ/Giường", 24_000_000, null, "preorder", 2, true, true, [], { "Kích thước": "1m6 x 2m, 1m8 x 2m", "Chất liệu": "Gỗ óc chó", "Giao hàng": "Đặt trước 3 tuần theo feed", "Bảo hành": "36 tháng" }, { template_version: "pdp_v2" }),
    prod("prd_ag_tu_thulam", "AG-TU-01", "Tủ quần áo 3 cánh Thu Lam", "/tu-quan-ao/tu-quan-ao-3-canh-thu-lam/", "Phòng ngủ/Tủ quần áo", 11_500_000, null, "in_stock", 1, true, false, ["Kích thước", "Chất liệu cánh"], { "Màu": "Trắng sữa" }),
    prod("prd_ag_ke_binhyen", "AG-KE-01", "Kệ tivi gỗ Bình Yên", "/ke-tivi/ke-tivi-go-binh-yen/", "Phòng khách/Kệ tivi", 3_600_000, null, "in_stock", 2, true, false, [], { "Kích thước": "180 x 40 x 50 cm", "Chất liệu": "Gỗ MDF phủ melamine" }),
    prod("prd_ag_ghe_ngoclan", "AG-GHE-01", "Ghế thư giãn Ngọc Lan", "/ghe/ghe-thu-gian-ngoc-lan/", "Phòng khách/Ghế", 6_900_000, null, "discontinued", 1, true, true, [], { "Chất liệu": "Khung gỗ tần bì, nệm mút", "Ghi chú": "Ngừng kinh doanh theo feed 25/11" }),
    prod("prd_ag_den_havy", "AG-DEN-01", "Đèn cây đứng Hạ Vy", "/den/den-cay-dung-ha-vy/", "Trang trí/Đèn", null, null, "unknown", 1, true, true, ["Công suất bóng"], { "Chiều cao": "165 cm" }, { source_updated_at: daysAgo(20), source_version: "feed_2026-11-09" }),
    prod("prd_ag_nem_emai", "AG-NEM-01", "Nệm lò xo túi Êm Ái", "/nem/nem-lo-xo-tui-em-ai/", "Phòng ngủ/Nệm", 8_900_000, 7_490_000, "in_stock", 4, true, true, [], { "Kích thước": "1m2, 1m4, 1m6, 1m8", "Độ dày": "25 cm", "Bảo hành": "10 năm theo nhà sản xuất" })
  );
  const rprod = (id: string, sku: string, name: string, path: string, specs: Record<string, string>, missing: string[]) =>
    ({ id, tenant_id: tn, site_id: S.remin, sku, name, url: rm(path), category: "Thiết bị âm thanh/Máy ghi âm", price_minor: null, sale_price_minor: null, currency: "VND", availability: "unknown", variants: 1, has_image: true, unique_content: false, missing_specs: missing, feed_source: "Nhập tay minh hoạ (chưa nối CMS/catalog chính thức)", source_updated_at: daysAgo(6), source_version: "manual_draft_1", template_version: "pdp_v1", specs: json(specs) });
  push("product_snapshots",
    rprod("prd_rm_ai", "RM-DEMO-AI", "Máy ghi âm AI (sản phẩm minh hoạ)", "/may-ghi-am-ai/", { "Kết nối": "USB-C, Bluetooth (minh hoạ)", "Tính năng": "Chuyển giọng nói thành văn bản (minh hoạ)" }, ["Thời lượng pin", "Bảo hành"]),
    rprod("prd_rm_mini", "RM-DEMO-MINI", "Máy ghi âm Mini (sản phẩm minh hoạ)", "/may-ghi-am-mini/", { "Kết nối": "USB-C (minh hoạ)" }, ["Thời lượng pin", "Dung lượng", "Bảo hành"]),
    rprod("prd_rm_pro", "RM-DEMO-PRO", "Máy ghi âm Pro (sản phẩm minh hoạ)", "/may-ghi-am-pro/", { "Kết nối": "USB-C, Bluetooth (minh hoạ)" }, ["Thời lượng pin", "Bảo hành"])
  );
  const gate = (key: string, label: string, ok: boolean, detail: string) => ({ key, label, ok, detail });
  push("template_versions",
    { id: "tv_ag_pdp_v1", tenant_id: tn, site_id: S.angia, template: "Trang sản phẩm", version: "pdp_v1", description: "Template sản phẩm hiện hành: tên, giá, ảnh, mô tả nhà cung cấp", status: "rolled_out", canary_urls: 0, quality_gates: json([gate("schema_valid", "Schema Product hợp lệ cú pháp", true, "Validate cú pháp đạt; không bảo đảm rich result"), gate("price_stock_fresh", "Giá và tồn kho lấy từ feed < 48 giờ", true, "Feed cập nhật hằng ngày")]), created_at: daysAgo(120), row_version: 3, canary_product_ids: [], updated_at: daysAgo(120) },
    { id: "tv_ag_pdp_v2", tenant_id: tn, site_id: S.angia, template: "Trang sản phẩm", version: "pdp_v2", description: "Thêm bảng thông số từ feed, khối so sánh biến thể, xử lý hết hàng/đặt trước, FAQ theo dữ kiện sản phẩm", status: "canary", canary_urls: 3, quality_gates: json([
      gate("unique_content", "Nội dung riêng hữu ích trên mọi URL canary và rollout", false, "3/10 sản phẩm còn mô tả trùng nhà cung cấp (Bàn trà Vân Mây, Tủ Thu Lam, Kệ Bình Yên)"),
      gate("price_stock_fresh", "Giá và tồn kho từ nguồn chính thức < 48 giờ", false, "Đèn Hạ Vy: feed cũ 20 ngày, giá chưa có"),
      gate("missing_specs", "Không thiếu thông số bắt buộc của danh mục", false, "Tủ Thu Lam thiếu Kích thước, Chất liệu cánh; Đèn Hạ Vy thiếu Công suất bóng"),
      gate("schema_valid", "Schema Product/Offer khớp dữ kiện hiển thị", true, "Availability lấy từ feed, không cố định InStock"),
      gate("duplicate_check", "Không có cặp trang trùng > 85% nội dung trong canary", true, "3 URL canary khác nhau rõ về thông số và ảnh"),
      gate("out_of_stock_handling", "Hết hàng giữ URL, hiện trạng thái, gợi ý thay thế", true, "Không xoá trang hết hàng; schema OutOfStock")
    ]), created_at: daysAgo(10), row_version: 4, canary_product_ids: ["prd_ag_sofa_hami", "prd_ag_sofa_thanhda", "prd_ag_giuong_annhien"], decision_note: "Canary 3 URL có đủ thông số và ảnh trước khi xét rollout", updated_at: daysAgo(6) },
    { id: "tv_ag_cat_v1", tenant_id: tn, site_id: S.angia, template: "Trang danh mục", version: "cat_v1", description: "Danh mục có đoạn giới thiệu riêng theo nhu cầu người mua, lọc theo facet đã duyệt", status: "rolled_out", canary_urls: 0, quality_gates: json([gate("facet_policy", "Facet theo chính sách đã duyệt", true, "Chỉ facet Chất liệu được lập chỉ mục")]), created_at: daysAgo(90), row_version: 2, canary_product_ids: [], updated_at: daysAgo(90) },
    { id: "tv_ag_city_v1", tenant_id: tn, site_id: S.angia, template: "Trang theo thành phố", version: "city_landing_v1", description: "Đề xuất cũ: sinh trang 'nội thất + tên quận' hàng loạt", status: "rolled_back", canary_urls: 5, quality_gates: json([gate("doorway", "Không tạo trang chỉ đổi địa danh", false, "5 URL canary trùng 92% nội dung, chỉ khác tên quận; đã rollback"), gate("unique_content", "Nội dung riêng hữu ích", false, "Không có dữ kiện riêng theo khu vực (showroom, tồn kho, giao hàng)")]), created_at: daysAgo(70), row_version: 3, canary_product_ids: [], decision_note: "Rollback: không nhân bản trang chỉ đổi địa danh; dùng trang showroom thật ở S31", updated_at: daysAgo(64) },
    { id: "tv_rm_pdp_v1", tenant_id: tn, site_id: S.remin, template: "Trang sản phẩm", version: "pdp_v1", description: "Bản nháp template sản phẩm REMIN; chờ nối nguồn catalog chính thức", status: "draft", canary_urls: 0, quality_gates: json([gate("official_source", "Có nguồn catalog chính thức", false, "Chưa nối CMS/catalog: giá và tồn kho chưa có nguồn")]), created_at: daysAgo(6), row_version: 1, canary_product_ids: [], updated_at: daysAgo(6) }
  );
  push("facet_policies",
    { id: "fp_ag_material", tenant_id: tn, site_id: S.angia, facet: "Chất liệu", example_values: "Gỗ sồi, gỗ óc chó, vải bố", policy: "index_follow", reason: "Có nhu cầu tìm kiếm riêng theo chất liệu và đủ ≥ 8 sản phẩm còn hàng mỗi giá trị", demand_evidence: "Keyword provider (mock): 'sofa gỗ sồi' có volume; GSC có impressions cho truy vấn chất liệu", inventory_note: "Mỗi giá trị ≥ 8 SKU còn hàng", decided_by: U.lan, decided_at: daysAgo(40), version: 1 },
    { id: "fp_ag_price", tenant_id: tn, site_id: S.angia, facet: "Khoảng giá", example_values: "Dưới 5 triệu, 5-15 triệu", policy: "noindex_follow", reason: "Hữu ích cho người dùng nhưng không có nhu cầu tìm kiếm riêng; trang thay đổi theo giá feed", demand_evidence: null, inventory_note: "Số SKU dao động theo khuyến mại", decided_by: U.lan, decided_at: daysAgo(40), version: 1 },
    { id: "fp_ag_sort", tenant_id: tn, site_id: S.angia, facet: "Sắp xếp, màu", example_values: "Giá tăng dần, màu be", policy: "no_url", reason: "Không tạo URL riêng: tổ hợp vô hạn, tốn crawl, không có giá trị tìm kiếm riêng", demand_evidence: null, inventory_note: null, decided_by: U.lan, decided_at: daysAgo(40), version: 1 }
  );

  // ---------- S31: 3 showroom hư cấu của An Gia, một chi nhánh lệch số điện thoại ----------
  const br = (id: string, name: string, address: string, phone: string, hours: string, area: string, lat: number, lng: number, path: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, project_id: P.angia, site_id: S.angia, name, address, phone, hours, category: "Cửa hàng nội thất", service_area: area, lat, lng, location_page_url: ag(path), source_of_truth: "Trang location trên website (đã duyệt bởi SEO Lead)", verified: true, profile_capability: "supported", nap_consistency: "consistent", nap_mismatches: json([]), rating: null, review_count: null, updated_at: daysAgo(5), version: 2, ...extra });
  push("branches",
    br("br_ag_caugiay", "Nội thất An Gia · Showroom Cầu Giấy (minh hoạ)", "Số 12 phố Minh Hoạ, Cầu Giấy, Hà Nội (địa chỉ minh hoạ)", "024 0000 1201", "Thứ 2 - Chủ nhật: 08:30 - 21:00", "Cầu Giấy, Đống Đa, Ba Đình, Tây Hồ", 21.0333, 105.79, "/showroom/cau-giay/", { rating: 4.6, review_count: 128 }),
    br("br_ag_longbien", "Nội thất An Gia · Showroom Long Biên (minh hoạ)", "Số 45 đường Minh Hoạ, Long Biên, Hà Nội (địa chỉ minh hoạ)", "024 0000 4502", "Thứ 2 - Chủ nhật: 09:00 - 20:30", "Long Biên, Gia Lâm, Hoàn Kiếm", 21.043, 105.888, "/showroom/long-bien/", { rating: 4.4, review_count: 57 }),
    br("br_ag_quan7", "Nội thất An Gia · Showroom Quận 7 (minh hoạ)", "Số 88 đường Minh Hoạ, Quận 7, TP. Hồ Chí Minh (địa chỉ minh hoạ)", "028 0000 0701", "Thứ 2 - Chủ nhật: 08:30 - 21:00", "Quận 7, Nhà Bè, Quận 4", 10.734, 106.722, "/showroom/quan-7/", {
      verified: false, profile_capability: "unknown", nap_consistency: "mismatch", rating: 4.2, review_count: 31,
      nap_mismatches: json([{ field: "phone", truth_source: "Trang location trên website (đã duyệt)", truth_value: "028 0000 0701", other_source: "Hồ sơ doanh nghiệp địa phương", other_value: "028 0000 0710", observed_at: daysAgo(2) }])
    })
  );
  const nap = (id: string, branch: string, source: string, label: string, name: string, address: string, phone: string, hours: string, evidence: string | null) =>
    ({ id, tenant_id: tn, branch_id: branch, source, source_label: label, name, address, phone, hours, evidence_url: evidence, observed_at: daysAgo(2) });
  push("nap_observations",
    nap("nap_cg_web", "br_ag_caugiay", "website_location_page", "Trang location trên website", "Nội thất An Gia · Showroom Cầu Giấy (minh hoạ)", "Số 12 phố Minh Hoạ, Cầu Giấy, Hà Nội (địa chỉ minh hoạ)", "024 0000 1201", "Thứ 2 - Chủ nhật: 08:30 - 21:00", ag("/showroom/cau-giay/")),
    nap("nap_cg_profile", "br_ag_caugiay", "local_profile", "Hồ sơ doanh nghiệp địa phương", "Nội thất An Gia · Showroom Cầu Giấy (minh hoạ)", "Số 12 phố Minh Hoạ, Cầu Giấy, Hà Nội (địa chỉ minh hoạ)", "024 0000 1201", "Thứ 2 - Chủ nhật: 08:30 - 21:00", null),
    nap("nap_lb_web", "br_ag_longbien", "website_location_page", "Trang location trên website", "Nội thất An Gia · Showroom Long Biên (minh hoạ)", "Số 45 đường Minh Hoạ, Long Biên, Hà Nội (địa chỉ minh hoạ)", "024 0000 4502", "Thứ 2 - Chủ nhật: 09:00 - 20:30", ag("/showroom/long-bien/")),
    nap("nap_lb_profile", "br_ag_longbien", "local_profile", "Hồ sơ doanh nghiệp địa phương", "Nội thất An Gia · Showroom Long Biên (minh hoạ)", "Số 45 đường Minh Hoạ, Long Biên, Hà Nội (địa chỉ minh hoạ)", "024 0000 4502", "Thứ 2 - Chủ nhật: 09:00 - 20:30", null),
    nap("nap_q7_web", "br_ag_quan7", "website_location_page", "Trang location trên website", "Nội thất An Gia · Showroom Quận 7 (minh hoạ)", "Số 88 đường Minh Hoạ, Quận 7, TP. Hồ Chí Minh (địa chỉ minh hoạ)", "028 0000 0701", "Thứ 2 - Chủ nhật: 08:30 - 21:00", ag("/showroom/quan-7/")),
    nap("nap_q7_profile", "br_ag_quan7", "local_profile", "Hồ sơ doanh nghiệp địa phương", "Nội thất An Gia · Showroom Quận 7 (minh hoạ)", "Số 88 đường Minh Hoạ, Quận 7, TP. Hồ Chí Minh (địa chỉ minh hoạ)", "028 0000 0710", "Thứ 2 - Chủ nhật: 08:30 - 21:00", null)
  );
  // Lưới 3x3 là mẫu đo theo toạ độ + thời điểm (không phải thứ hạng chung toàn thành phố)
  const grid = (branch: string, query: string, lat0: number, lng0: number, cells: (number | "out" | "err")[], when: string, prefix: string) =>
    cells.map((c, i) => {
      const r = Math.floor(i / 3);
      const col = i % 3;
      return { id: `${prefix}_${r}${col}`, tenant_id: tn, branch_id: branch, query, grid_point: `${"ABC"[r]}${col + 1}`, lat: Math.round((lat0 + (1 - r) * 0.01) * 10000) / 10000, lng: Math.round((lng0 + (col - 1) * 0.01) * 10000) / 10000, position: typeof c === "number" ? c : null, status: c === "out" ? "outside_top_n" : c === "err" ? "error" : "found", provider: "local_grid_provider (mock)", captured_at: when };
    });
  push("local_snapshots",
    ...grid("br_ag_caugiay", "showroom nội thất cầu giấy", 21.0333, 105.79, [4, 2, 6, 2, 1, 3, 7, "out", "err"], daysAgo(1.2), "ls_cg"),
    ...grid("br_ag_quan7", "sofa quận 7", 10.734, 106.722, [5, 3, "out", 3, 2, 8, "out", 9, 12], daysAgo(1.3), "ls_q7")
  );
  push("review_reply_drafts",
    { id: "rrd_cg_5", tenant_id: tn, branch_id: "br_ag_caugiay", review_excerpt: "Nhân viên tư vấn kỹ về chất liệu, giao hàng đúng hẹn.", rating: 5, draft: "Cảm ơn anh/chị đã dành thời gian chia sẻ. Đội tư vấn showroom Cầu Giấy sẽ tiếp tục hỗ trợ khi anh/chị cần bảo hành hoặc vệ sinh sofa.", status: "draft", created_by: U.lan, approved_by: null, created_at: hoursAgo(20), version: 1, review_source: "Hồ sơ doanh nghiệp địa phương (đọc qua API, minh hoạ)", review_date: "2026-11-26", updated_at: hoursAgo(20) },
    { id: "rrd_q7_2", tenant_id: tn, branch_id: "br_ag_quan7", review_excerpt: "Giao hàng trễ 3 ngày so với hẹn, phải gọi nhiều lần mới có người trả lời.", rating: 2, draft: "Chúng tôi xin lỗi vì đơn hàng giao trễ và việc liên hệ khó khăn. Showroom Quận 7 đã ghi nhận trường hợp của anh/chị; bộ phận giao vận sẽ gọi lại để xác nhận lịch và hướng xử lý. Anh/chị có thể liên hệ trực tiếp showroom theo số trên trang chi nhánh.", status: "approved", created_by: U.lan, approved_by: U.lan, created_at: daysAgo(2), version: 2, review_source: "Hồ sơ doanh nghiệp địa phương (đọc qua API, minh hoạ)", review_date: "2026-11-25", approved_at: daysAgo(1.5), updated_at: daysAgo(1.5) },
    { id: "rrd_lb_4", tenant_id: tn, branch_id: "br_ag_longbien", review_excerpt: "Sản phẩm đẹp, giá hơi cao so với mặt bằng chung.", rating: 4, draft: "Cảm ơn anh/chị đã ghé showroom Long Biên. Chúng tôi ghi nhận góp ý về giá và sẽ chia sẻ thêm thông tin chất liệu, bảo hành để anh/chị dễ so sánh.", status: "sent_manually", created_by: U.lan, approved_by: U.lan, created_at: daysAgo(6), version: 3, review_source: "Hồ sơ doanh nghiệp địa phương (đọc qua API, minh hoạ)", review_date: "2026-11-21", approved_at: daysAgo(5.5), sent_by: U.lan, sent_at: daysAgo(5), sent_note: "Gửi thủ công trên giao diện hồ sơ doanh nghiệp", updated_at: daysAgo(5) }
  );
  push("local_proposals", { id: "lpr_q7_phone", tenant_id: tn, project_id: P.angia, branch_id: "br_ag_quan7", field: "phone", current_value: "028 0000 0710", proposed_value: "028 0000 0701", source_ref: "Trang location /showroom/quan-7/ đã duyệt; xác nhận của quản lý showroom (minh hoạ)", reason: "Số trên hồ sơ địa phương lệch nguồn chuẩn", target: "local_profile", status: "proposed", created_by: U.lan, created_at: daysAgo(1), version: 1 });

  // ---------- S32: backlink có provider + license + first/last seen; PR có quyền liên hệ ----------
  const bprov = "Backlink provider (mock)";
  const lic = "Giấy phép dùng nội bộ, không phân phối lại (minh hoạ)";
  const bl = (id: string, source_url: string, target: string, anchor: string | null, rel: string, auth: number | null, first_seen: string, last_seen: string, state: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, site_id: S.academy, source_url, source_domain: new URL(source_url).hostname, target_url: ac(target), anchor, rel, provider: bprov, provider_authority: auth, license: lic, first_seen, last_seen, state, recrawl_status: null, recrawled_at: null, version: 1, demo_recrawl_result: null, previous_state: null, ...extra });
  push("backlink_observations",
    bl("bl_01", "https://tapchi-quantri.example.vn/cong-nghe/ai-agent-cho-sme", "/blog/lua-chon-ai-agent-phu-hop/", "chọn AI Agent phù hợp", "follow", 62, "2026-09-14", "2026-11-27", "live"),
    bl("bl_02", "https://congdong-sme.example.vn/bai-viet/crm-nho", "/blog/crm-cho-doanh-nghiep-nho/", "CRM cho doanh nghiệp nhỏ", "follow", 41, "2026-08-02", "2026-11-26", "live"),
    bl("bl_03", "https://hoithao-ai.example.org/dien-gia-2026", "/", "TAKI Academy", "nofollow", 55, "2026-10-05", "2026-11-27", "live"),
    bl("bl_04", "https://blog-banhang.example.vn/tu-dong-hoa-ban-hang", "/blog/tu-dong-hoa-ban-hang-bang-ai/", "tự động hoá bán hàng", "follow", 33, "2026-07-21", "2026-11-25", "live"),
    bl("bl_05", "https://danhba-daotao.example.vn/to-chuc/taki", "/", "demo.taki.vn", "ugc", 18, "2026-06-10", "2026-11-24", "live"),
    bl("bl_06", "https://kenh-startup.example.vn/review-khoa-hoc-ai", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "khoá học AI Agent", "follow", 47, "2026-11-25", "2026-11-27", "new"),
    bl("bl_07", "https://bantin-quanly.example.vn/so-48/kpi-okr", "/blog/kpi-okr-cho-sme/", "KPI và OKR cho SME", "follow", 29, "2026-11-27", "2026-11-27", "new"),
    bl("bl_08", "https://forum-chuyendoiso.example.vn/thread/2211", "/blog/crm-cho-doanh-nghiep-nho/", "bài này", "ugc", 22, "2026-09-01", "2026-11-18", "lost_unverified", { demo_recrawl_result: "present" }),
    bl("bl_09", "https://tin-doanhnghiep.example.vn/archive/2025/ai-cho-sme", "/blog/lua-chon-ai-agent-phu-hop/", "AI Agent", "follow", 51, "2026-05-12", "2026-11-16", "lost_unverified", { demo_recrawl_result: "page_404" }),
    bl("bl_10", "https://agency-marketing.example.vn/doi-tac", "/", "TAKI", "follow", 38, "2026-03-02", "2026-11-02", "lost_verified", { recrawl_status: "HTTP 200 nhưng trang không còn link tới demo.taki.vn", recrawled_at: daysAgo(20), previous_state: "lost_unverified" }),
    bl("bl_11", "https://hoc-ai-moi-ngay.example.vn/tong-hop-khoa-hoc", "/khoa-hoc/minh-tri-kinh-doanh/", "Minh Trí Kinh Doanh", "follow", 26, "2026-08-19", "2026-11-26", "recovered", { recrawl_status: "Link xuất hiện lại sau khi đối tác sửa trang", recrawled_at: daysAgo(9), previous_state: "lost_unverified" })
  );
  push("pr_opportunities",
    { id: "pr_sme_measure", tenant_id: tn, project_id: P.academy, title: "Bài phân tích: doanh nghiệp nhỏ đo hiệu quả AI Agent thế nào", target_publication: "Tạp chí quản trị (minh hoạ) · chuyên mục Công nghệ", target_domain: "tapchi-quantri.example.vn", asset_ref: ac("/blog/bang-kiem-tu-dong-hoa/"), rationale: "Chuyên mục đã dẫn bài AI Agent của site (bl_01); asset 'Bảng kiểm tự động hoá' có khung đo riêng, chưa được dẫn ở đâu.", outreach_draft: "Chào anh/chị biên tập viên, chúng tôi có bảng kiểm tự động hoá cho doanh nghiệp nhỏ kèm cách đo hiệu quả theo từng bước. Nếu chuyên mục quan tâm, chúng tôi có thể gửi bản tóm tắt phương pháp và để anh/chị tự đánh giá trước khi dẫn nguồn.", status: "draft", owner_user_id: U.lan, created_at: daysAgo(4), version: 2, contact_rights: "public_editorial_contact", evidence: json([{ kind: "backlink", ref: "bl_01" }, { kind: "asset", ref: ac("/blog/bang-kiem-tu-dong-hoa/") }]), provider_authority: 62, authority_provider: bprov, updated_at: daysAgo(3) },
    { id: "pr_case_study", tenant_id: tn, project_id: P.academy, title: "Chia sẻ case study tự động hoá bán hàng", target_publication: "Bản tin quản lý (minh hoạ)", target_domain: "bantin-quanly.example.vn", asset_ref: null, rationale: "Bản tin vừa dẫn bài KPI/OKR (bl_07). Cần khách hàng đồng ý công bố trước khi đề xuất case study.", outreach_draft: null, status: "idea", owner_user_id: U.thu, created_at: daysAgo(2), version: 1, contact_rights: "unknown", evidence: json([{ kind: "backlink", ref: "bl_07" }]), provider_authority: 29, authority_provider: bprov, updated_at: daysAgo(2) },
    { id: "pr_event_speaker", tenant_id: tn, project_id: P.academy, title: "Cập nhật hồ sơ diễn giả hội thảo AI 2026", target_publication: "Hội thảo AI (minh hoạ)", target_domain: "hoithao-ai.example.org", asset_ref: ac("/"), rationale: "Trang diễn giả đang link nofollow tới trang chủ; đề nghị cập nhật mô tả chương trình đúng.", outreach_draft: "Chào ban tổ chức, nhờ anh/chị cập nhật mô tả chương trình theo nội dung đính kèm.", status: "sent_manually", owner_user_id: U.lan, created_at: daysAgo(15), version: 3, contact_rights: "existing_relationship", evidence: json([{ kind: "backlink", ref: "bl_03" }]), provider_authority: 55, authority_provider: bprov, sent_note: "Gửi thủ công qua email ban tổ chức ngày 16/11", updated_at: daysAgo(13) }
  );

  // ---------- S33: thêm theo dõi cho An Gia (agency viewer đọc được) ----------
  const kwAg = (id: string, text: string, intent: string) =>
    ({ id, tenant_id: tn, project_id: P.angia, site_id: S.angia, locale: "vi-VN", text, normalized_text: text, is_brand: false, intent, job_to_be_done: null, volume_point: null, volume_low: null, volume_high: null, volume_source: "keyword_provider (mock): chưa truy vấn", volume_period: null, volume_geo: "VN", difficulty: null, difficulty_source: null, business_fit: 0.8, current_position: null, mapped_url: null, cluster_id: null, status: "active", provenance: json([{ source: "manual", at: daysAgo(30) }]), created_at: daysAgo(30), updated_at: daysAgo(30), version: 1 });
  push("keywords", kwAg("kw_g5_ag_sofa_hn", "sofa gỗ hà nội", "commercial"), kwAg("kw_g5_ag_showroom_q7", "showroom nội thất quận 7", "commercial"));
  const rtAg = (id: string, kw: string, geo: string) => ({ id, tenant_id: tn, project_id: P.angia, site_id: S.angia, keyword_id: kw, engine: "google", locale: "vi-VN", geo, device: "mobile", top_n: 100, frequency: "weekly", provider: "serp_provider (mock)", status: "active", created_at: daysAgo(30) });
  push("rank_tracks", rtAg("rt_g5_ag_sofa", "kw_g5_ag_sofa_hn", "Hà Nội, VN"), rtAg("rt_g5_ag_q7", "kw_g5_ag_showroom_q7", "TP. Hồ Chí Minh, VN"));
  push("rank_observations",
    { id: "ro_g5_ag_sofa_1121", tenant_id: tn, track_id: "rt_g5_ag_sofa", observed_on: "2026-11-21", position: 14, url: ag("/sofa/"), serp_features: [], status: "found", error: null, provider: "serp_provider (mock)", captured_at: daysAgo(8) },
    { id: "ro_g5_ag_sofa_1128", tenant_id: tn, track_id: "rt_g5_ag_sofa", observed_on: "2026-11-28", position: 12, url: ag("/sofa/"), serp_features: ["local_pack"], status: "found", error: null, provider: "serp_provider (mock)", captured_at: daysAgo(1) },
    { id: "ro_g5_ag_q7_1121", tenant_id: tn, track_id: "rt_g5_ag_q7", observed_on: "2026-11-21", position: 6, url: ag("/showroom/quan-7/"), serp_features: ["local_pack"], status: "found", error: null, provider: "serp_provider (mock)", captured_at: daysAgo(8) },
    { id: "ro_g5_ag_q7_1128", tenant_id: tn, track_id: "rt_g5_ag_q7", observed_on: "2026-11-28", position: null, url: null, serp_features: [], status: "not_checked", error: null, provider: "serp_provider (mock)", captured_at: daysAgo(1) }
  );

  // ---------- S34: surface SERP provider tách riêng (cũ hơn vr_golden) + referral AI từ GA4 ----------
  push("prompt_sets", { id: "ps_academy_aio", tenant_id: tn, project_id: P.academy, name: "Truy vấn có khả năng hiện AI Overview", version: "v1", locale: "vi-VN", geography: "Hà Nội, VN", purpose: "Ghi nhận AI Overview trên SERP qua SERP provider; khác model API và giao diện người dùng", locked: true, created_by: U.linh, created_at: daysAgo(20) });
  const AIO: [string, string][] = [["discovery", "ai agent là gì"], ["comparison", "chatbot và ai agent khác nhau thế nào"], ["discovery", "tự động hoá bán hàng"], ["purchase", "khoá học ai agent"], ["support", "cách viết prompt cho chủ doanh nghiệp"]];
  AIO.forEach(([stage, q], i) => push("prompt_items", { id: `pi_aio_${i + 1}`, tenant_id: tn, prompt_set_id: "ps_academy_aio", stage, exact_prompt: q }));
  push("visibility_runs", { id: "vr_serp_aio", tenant_id: tn, project_id: P.academy, site_id: S.academy, prompt_set_id: "ps_academy_aio", prompt_set_version: "v1", surface: "serp_provider", provider: "serp_provider (mock)", model: null, collection_method: "serp_ai_overview_capture", method_version: "aio_capture_v1", locale: "vi-VN", geography: "Hà Nội, VN", repetitions: 1, requested: 5, status: "completed", budget_reservation_id: null, started_at: daysAgo(9), finished_at: daysAgo(9), created_by: U.linh, created_at: daysAgo(9) });
  const aio: [boolean, boolean, string | null][] = [[true, true, null], [true, false, null], [false, false, null], [true, false, null], [false, false, "unsupported"]];
  aio.forEach(([hasAio, cited, st], i) => {
    const status = st ?? "ok";
    push("ai_responses", { id: `air_aio_${i + 1}`, tenant_id: tn, run_id: "vr_serp_aio", prompt_item_id: `pi_aio_${i + 1}`, repetition: 1, status, error: status === "unsupported" ? "Provider không trả khối AI Overview cho truy vấn này (không phải 'không xuất hiện')" : null, response_excerpt: status !== "ok" ? null : hasAio ? "Khối AI Overview có trên SERP tại thời điểm thu thập." : "SERP không có khối AI Overview tại thời điểm thu thập.", brand_mentioned: cited, site_cited: cited, collected_at: daysAgo(9) });
    if (cited) push("citation_observations", { id: `cit_aio_${i + 1}`, tenant_id: tn, response_id: `air_aio_${i + 1}`, kind: "citation", url: ac("/blog/lua-chon-ai-agent-phu-hop/"), domain: DOMAIN.academy, name: null, position: 2, is_own: true });
    if (hasAio && !cited) push("citation_observations", { id: `cit_aio_comp_${i + 1}`, tenant_id: tn, response_id: `air_aio_${i + 1}`, kind: "citation", url: "https://example-competitor.vn/ai-agent", domain: "example-competitor.vn", name: null, position: 1, is_own: false });
  });
  const ref = (id: string, start: string, end: string, referrer: string, landing: string, sessions: number, engaged: number, keyEvents: number) =>
    ({ id, tenant_id: tn, site_id: S.academy, period_start: start, period_end: end, referrer, landing_page: ac(landing), sessions, engaged_sessions: engaged, key_events: keyEvents, source_system: "GA4 Data API · session source (minh hoạ)", definition: "Phiên có session source thuộc danh sách domain trợ lý AI đã biết; không gồm lượt dùng AI không gửi referrer", data_through: start === PERIOD.start ? PERIOD.end : PERIOD.prevEnd });
  push("ai_referral_observations",
    ref("aref_cur_chatgpt_1", PERIOD.start, PERIOD.end, "chatgpt.com", "/blog/lua-chon-ai-agent-phu-hop/", 312, 201, 9),
    ref("aref_cur_chatgpt_2", PERIOD.start, PERIOD.end, "chatgpt.com", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", 148, 102, 11),
    ref("aref_cur_perplexity", PERIOD.start, PERIOD.end, "perplexity.ai", "/blog/lua-chon-ai-agent-phu-hop/", 86, 60, 2),
    ref("aref_cur_copilot", PERIOD.start, PERIOD.end, "copilot.microsoft.com", "/blog/crm-cho-doanh-nghiep-nho/", 41, 25, 1),
    ref("aref_cur_gemini", PERIOD.start, PERIOD.end, "gemini.google.com", "/blog/tu-dong-hoa-ban-hang-bang-ai/", 29, 17, 0),
    ref("aref_prev_chatgpt", PERIOD.prevStart, PERIOD.prevEnd, "chatgpt.com", "/blog/lua-chon-ai-agent-phu-hop/", 268, 170, 7),
    ref("aref_prev_perplexity", PERIOD.prevStart, PERIOD.prevEnd, "perplexity.ai", "/blog/lua-chon-ai-agent-phu-hop/", 64, 41, 1),
    ref("aref_prev_copilot", PERIOD.prevStart, PERIOD.prevEnd, "copilot.microsoft.com", "/blog/crm-cho-doanh-nghiep-nho/", 22, 13, 0)
  );

  return t;
}
