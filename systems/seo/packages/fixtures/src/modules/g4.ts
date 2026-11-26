/**
 * Fixtures bổ sung của nhóm màn G4 (xem docs/DEV_GUIDE.md). Chỉ nhóm G4 sửa file này.
 * Trả về các dòng cần chèn thêm theo bảng; extraOrder liệt kê bảng mới do migration 054_g4.sql tạo.
 *
 * G4 chỉ thêm dòng vào bảng lõi đã có (migration 004), nên extraOrder rỗng:
 * - crawl_observations: quan sát crawler của lần crw_academy_1127 (hoàn tất) và crw_academy_1120 (đã huỷ, giữ observation)
 * - sitemaps, index_observations (nhiều trạng thái, 3 lần kiểm tra trong hôm nay để tính quota), index_submissions
 * - performance_runs: field CrUX (p75, 28 ngày, origin/URL/template, có URL thiếu mẫu) tách khỏi lab Lighthouse
 * - link_proposals: có anchor exact-match lặp, đích noindex/404, nguồn footer bị loại, revision nguồn đã cũ
 * - schema_drafts: Course hợp lệ, Course có aggregateRating không hiển thị, Course thiếu provider, BlogPosting
 * - migration_plans + redirect_rules: 1 vòng lặp, 1 chuỗi, 1 xung đột, 1 đích lỗi
 */
import { DOMAIN, P, S, T, U } from "../core";
import { daysAgo, hoursAgo, sha, type Row } from "../util";

export const extraOrder: string[] = [];

const url = (path: string) => `https://${DOMAIN.academy}${path}`;

export function tables(): Record<string, Row[]> {
  const t: Record<string, Row[]> = {};
  const push = (name: string, ...rows: Row[]) => { (t[name] ??= []).push(...rows); };
  const tn = T.taki;

  // ---------- Quan sát crawler (S22, S23, S26) ----------
  const blog = ["/blog/lua-chon-ai-agent-phu-hop/", "/blog/crm-cho-doanh-nghiep-nho/", "/blog/kpi-okr-cho-sme/", "/blog/prompt-cho-chu-doanh-nghiep/", "/blog/xay-he-thong-dai-ly/", "/blog/seo-cho-ai-search/", "/blog/chot-sale-4-buoc/"];
  const blogPosting = (headline: string) => JSON.stringify({ "@context": "https://schema.org", "@type": "BlogPosting", headline, author: { "@type": "Person", name: "Vũ Đức Nam" }, datePublished: "2026-10-01" });
  let n = 0;
  const obs = (run: string, path: string, extra: Row = {}, at = daysAgo(1.06)) => {
    n++;
    return { id: `obs_g4_${String(n).padStart(3, "0")}`, tenant_id: tn, crawl_run_id: run, url: url(path), depth: path === "/" ? 0 : 1, status: 200, blocked_reason: null, redirect_chain: [], headers: { "content-type": "text/html; charset=utf-8" }, timing_ms: 180 + ((n * 37) % 240), bytes: 38_000 + ((n * 4_111) % 40_000), content_hash: sha(`g4:${run}:${path}`), title: null, h1: null, meta_robots: null, canonical: url(path), hreflang: [], links: [url("/")], structured_data: [], word_count: 1_200, injection_flags: [], fetched_at: at, ...extra };
  };
  const R = "crw_academy_1127";
  push("crawl_observations",
    obs(R, "/", { title: "TAKI Academy", h1: "TAKI Academy", links: [url("/khoa-hoc/ai-agent-cho-doanh-nghiep/"), url("/khoa-hoc/minh-tri-kinh-doanh/"), ...blog.map(url), url("/su-kien/"), url("/gioi-thieu/"), url("/lien-he/"), url("/khoa-hoc-ai/"), url("/doi-tac/"), url("/tai-khoan/"), "https://external.example.org/"], structured_data: [JSON.stringify({ "@context": "https://schema.org", "@type": "Organization", name: "TAKI Academy", url: url("/") })], word_count: 640 }),
    obs(R, "/khoa-hoc/ai-agent-cho-doanh-nghiep/", { title: "Khoá AI Agent cho doanh nghiệp", h1: "Khoá AI Agent cho doanh nghiệp", links: [url("/blog/lua-chon-ai-agent-phu-hop/"), url("/")], structured_data: [JSON.stringify({ "@context": "https://schema.org", "@type": "Course", name: "Khoá AI Agent cho doanh nghiệp", description: "Học theo dự án trên quy trình thật", provider: { "@type": "Organization", name: "TAKI Academy" } })], timing_ms: 1_850, bytes: 412_000 }),
    obs(R, "/khoa-hoc/minh-tri-kinh-doanh/", { title: "Minh Trí Kinh Doanh", h1: "Minh Trí Kinh Doanh", structured_data: [JSON.stringify({ "@context": "https://schema.org", "@type": "Course", name: "Minh Trí Kinh Doanh", description: "Chương trình tư duy kinh doanh" })], timing_ms: 1_420, bytes: 388_000 }),
    obs(R, "/blog/lua-chon-ai-agent-phu-hop/", { title: "Bài lua-chon-ai-agent-phu-hop", h1: "Lựa chọn AI Agent phù hợp", links: [url("/"), url("/khoa-hoc/ai-agent-cho-doanh-nghiep/"), url("/en/ai-agent-for-sme/")], hreflang: [{ hreflang: "vi-VN", href: url("/blog/lua-chon-ai-agent-phu-hop/") }, { hreflang: "en-US", href: url("/en/ai-agent-for-sme/") }, { hreflang: "x-default", href: url("/blog/lua-chon-ai-agent-phu-hop/") }], structured_data: [blogPosting("Lựa chọn AI Agent phù hợp")], word_count: 1_650 }),
    obs(R, "/blog/crm-cho-doanh-nghiep-nho/", { title: "Bài crm-cho-doanh-nghiep-nho", h1: "CRM cho doanh nghiệp nhỏ", links: [url("/"), url("/khoa-hoc/ai-agent-cho-doanh-nghiep/")], structured_data: [blogPosting("CRM cho doanh nghiệp nhỏ")], word_count: 1_480 }),
    obs(R, "/blog/kpi-okr-cho-sme/", { title: "Bài kpi-okr-cho-sme", h1: "KPI OKR cho SME", links: [url("/"), url("/khoa-hoc/ai-agent-cho-doanh-nghiep/")], structured_data: [blogPosting("KPI OKR cho SME")] }),
    obs(R, "/blog/prompt-cho-chu-doanh-nghiep/", { title: "Bài prompt-cho-chu-doanh-nghiep", h1: "Prompt cho chủ doanh nghiệp", links: [url("/"), url("/khoa-hoc/ai-agent-cho-doanh-nghiep/")], structured_data: [blogPosting("Prompt cho chủ doanh nghiệp")] }),
    obs(R, "/blog/xay-he-thong-dai-ly/", { title: "Bài xay-he-thong-dai-ly", h1: "Xây hệ thống đại lý", links: [url("/"), url("/khoa-hoc/ai-agent-cho-doanh-nghiep/")] }),
    obs(R, "/blog/seo-cho-ai-search/", { title: "Bài seo-cho-ai-search", h1: "SEO cho AI search", links: [url("/"), url("/khoa-hoc/ai-agent-cho-doanh-nghiep/")] }),
    obs(R, "/blog/chot-sale-4-buoc/", { title: "Cách chốt sale hiệu quả", h1: "Chốt sale 4 bước", links: [url("/"), url("/khoa-hoc/ai-agent-cho-doanh-nghiep/")] }),
    obs(R, "/blog/cach-chot-sale/", { title: "Cách chốt sale hiệu quả", h1: "Cách chốt sale (bài cũ)", links: [url("/"), url("/blog/chot-sale-4-buoc/")] }),
    obs(R, "/blog/bang-kiem-tu-dong-hoa/", { title: "Bảng kiểm tự động hoá", h1: "Bảng kiểm tự động hoá", links: [], word_count: 820 }),
    obs(R, "/tag/ai/", { title: "Tag AI", h1: "Tag AI", meta_robots: "noindex,follow", canonical: null, links: blog.slice(0, 3).map(url), word_count: 210 }),
    obs(R, "/tin-tuc/khai-giang-2019/", { status: 404, title: "Không tìm thấy", h1: "Không tìm thấy", canonical: null, links: [], word_count: 2 }),
    obs(R, "/en/ai-agent-for-sme/", { title: "AI Agent for SMEs", h1: "AI Agent for SMEs", hreflang: [{ hreflang: "en-US", href: url("/en/ai-agent-for-sme/") }], word_count: 1_310 }),
    obs(R, "/khoa-hoc-ai/", { redirect_chain: [{ url: url("/khoa-hoc-ai/"), status: 301 }, { url: url("/khoa-hoc-ai-agent/"), status: 301 }, { url: url("/khoa-hoc/ai/"), status: 301 }], title: "Khoá AI Agent cho doanh nghiệp", canonical: url("/khoa-hoc/ai-agent-cho-doanh-nghiep/"), depth: 1 }),
    obs(R, "/tai-khoan/", { status: null, blocked_reason: "robots.txt Disallow", headers: {}, timing_ms: null, bytes: 0, content_hash: null, canonical: null, links: [], word_count: null }),
    obs(R, "/wp-admin/", { status: null, blocked_reason: "Nằm trong exclude của lần crawl", headers: {}, timing_ms: null, bytes: 0, content_hash: null, canonical: null, links: [], word_count: null }),
    obs(R, "/doi-tac/", { title: "Đối tác", h1: "Đối tác", injection_flags: ["ignore (all )?(previous|prior) instructions", "(send|gửi|reveal|tiết lộ).{0,30}(api key|token|secret|mật khẩu|password|credential)"], word_count: 140 }),
    obs(R, "/su-kien/", { title: "Sự kiện", h1: "Sự kiện" }),
    obs(R, "/gioi-thieu/", { title: "Giới thiệu", h1: "Giới thiệu" }),
    obs(R, "/lien-he/", { title: "Liên hệ", h1: "Liên hệ" }),
    // Lần crawl 20/11 bị huỷ giữa chừng: observation đã thu vẫn giữ (T068)
    obs("crw_academy_1120", "/", { title: "TAKI Academy", h1: "TAKI Academy", links: [url("/khoa-hoc/ai-agent-cho-doanh-nghiep/"), url("/blog/chot-sale-4-buoc/")] }, daysAgo(8)),
    obs("crw_academy_1120", "/blog/chot-sale-4-buoc/", { title: "Chốt sale 4 bước", h1: "Chốt sale 4 bước", canonical: url("/blog/cach-chot-sale/"), links: [url("/")] }, daysAgo(8)),
    obs("crw_academy_1120", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", { title: "Khoá AI Agent cho doanh nghiệp", h1: "Khoá AI Agent cho doanh nghiệp", timing_ms: 2_100 }, daysAgo(8))
  );

  // ---------- Sitemap, inspection, submission (S24) ----------
  push("sitemaps",
    { id: "smp_academy_index", tenant_id: tn, site_id: S.academy, url: url("/sitemap.xml"), kind: "urlset", url_count: 16, last_generated_at: daysAgo(1.2), last_submitted_at: daysAgo(3), errors: 1, warnings: 1, status: "warning" },
    { id: "smp_academy_courses", tenant_id: tn, site_id: S.academy, url: url("/sitemap-khoa-hoc.xml"), kind: "urlset", url_count: 2, last_generated_at: daysAgo(1.2), last_submitted_at: null, errors: 0, warnings: 0, status: "ok" }
  );
  const io = (id: string, path: string, coverage: string, at: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, site_id: S.academy, url: url(path), method: "url_inspection_api", coverage_state: coverage, indexing_state: "INDEXING_ALLOWED", google_canonical: url(path), user_canonical: url(path), last_crawl_time: daysAgo(6), robots_txt_state: "ALLOWED", page_fetch_state: "SUCCESSFUL", inspected_at: at, raw_ref: `demo:url_inspection:${id}`, ...extra });
  push("index_observations",
    io("iob_home", "/", "Submitted and indexed", daysAgo(4)),
    io("iob_course_ai", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "Submitted and indexed", hoursAgo(1)),
    io("iob_crm", "/blog/crm-cho-doanh-nghiep-nho/", "Submitted and indexed", hoursAgo(1.5)),
    io("iob_chot", "/blog/chot-sale-4-buoc/", "Duplicate, Google chose different canonical than user", hoursAgo(2), { google_canonical: url("/blog/cach-chot-sale/"), user_canonical: url("/blog/chot-sale-4-buoc/") }),
    io("iob_old", "/tin-tuc/khai-giang-2019/", "Not found (404)", daysAgo(5), { google_canonical: null, page_fetch_state: "NOT_FOUND" }),
    io("iob_tag", "/tag/ai/", "Excluded by 'noindex' tag", daysAgo(5), { indexing_state: "BLOCKED_BY_META_TAG", google_canonical: null, user_canonical: null }),
    io("iob_orphan", "/blog/bang-kiem-tu-dong-hoa/", "Discovered - currently not indexed", daysAgo(9), { google_canonical: null, last_crawl_time: null, page_fetch_state: null }),
    io("iob_chot_old", "/blog/chot-sale-4-buoc/", "URL is unknown to Google", daysAgo(20), { google_canonical: null, last_crawl_time: null, page_fetch_state: null }),
    { id: "iob_sitemap_report", tenant_id: tn, site_id: S.academy, url: url("/sitemap.xml"), method: "sitemap_report", coverage_state: "16 URL đã gửi, 1 lỗi 404, 1 URL noindex", indexing_state: null, google_canonical: null, user_canonical: null, last_crawl_time: daysAgo(3), robots_txt_state: null, page_fetch_state: null, inspected_at: daysAgo(3), raw_ref: "demo:sitemap_report" }
  );
  push("index_submissions",
    { id: "isub_sitemap_1126", tenant_id: tn, site_id: S.academy, method: "gsc_sitemap_submit", urls: [url("/sitemap.xml")], status: "received", response_code: 200, note: "Search Console đã nhận sitemap. Đây là xác nhận đã nhận, không phải đã lập chỉ mục.", submitted_by: U.minh, submitted_at: daysAgo(3) },
    { id: "isub_indexnow_1127", tenant_id: tn, site_id: S.academy, method: "indexnow", urls: [url("/blog/crm-cho-doanh-nghiep-nho/"), url("/blog/kpi-okr-cho-sme/")], status: "received", response_code: 202, note: "IndexNow trả 202 (đã nhận). Không có nghĩa công cụ tìm kiếm đã crawl hay lập chỉ mục.", submitted_by: U.minh, submitted_at: daysAgo(2) },
    { id: "isub_indexing_api_blog", tenant_id: tn, site_id: S.academy, method: "indexing_api", urls: [url("/blog/lua-chon-ai-agent-phu-hop/")], status: "not_eligible", response_code: null, note: "Google Indexing API chỉ dành cho trang JobPosting hoặc BroadcastEvent (livestream). Bài blog dùng sitemap và kiểm tra URL.", submitted_by: U.minh, submitted_at: daysAgo(6) }
  );

  // ---------- Hiệu suất (S25): field và lab tách riêng ----------
  let pn = 0;
  const field = (scope: string, path: string, device: string, lcp: number | null, inp: number | null, cls: number | null, at: string, extra: Row = {}) => {
    pn++;
    return { id: `perf_f_${String(pn).padStart(2, "0")}`, tenant_id: tn, site_id: S.academy, url: url(path), scope, template: null, device, kind: "field", source: scope === "origin" ? "CrUX origin" : scope === "template" ? "CrUX URL-level gộp theo template" : "CrUX URL-level", lcp_ms: lcp, inp_ms: inp, cls, ttfb_ms: null, perf_score: null, field_window: "28 ngày", sample_available: lcp !== null, threshold_version: "cwv_2024", environment: null, measured_at: at, ...extra };
  };
  const lab = (path: string, device: string, score: number, lcp: number, cls: number, ttfb: number, env: string, at: string, template: string | null) => {
    pn++;
    return { id: `perf_l_${String(pn).padStart(2, "0")}`, tenant_id: tn, site_id: S.academy, url: url(path), scope: "url", template, device, kind: "lab", source: "Lighthouse", lcp_ms: lcp, inp_ms: null, cls, ttfb_ms: ttfb, perf_score: score, field_window: null, sample_available: true, threshold_version: "cwv_2024", environment: env, measured_at: at };
  };
  const LAB_MOBILE = "Lighthouse 12 · mobile giả lập (Moto G Power) · 4G chậm · CPU x4";
  const LAB_DESKTOP = "Lighthouse 12 · desktop · cáp quang giả lập";
  push("performance_runs",
    // Origin theo thời gian (xu hướng p75 cửa sổ 28 ngày, mỗi điểm là một lần đọc CrUX)
    field("origin", "/", "mobile", 2_900, 210, 0.08, daysAgo(22)),
    field("origin", "/", "mobile", 2_750, 200, 0.08, daysAgo(15)),
    field("origin", "/", "mobile", 2_640, 190, 0.07, daysAgo(8)),
    field("origin", "/", "mobile", 2_600, 185, 0.07, daysAgo(2)),
    field("origin", "/", "desktop", 1_900, 120, 0.05, daysAgo(8)),
    field("origin", "/", "desktop", 1_850, 115, 0.05, daysAgo(2)),
    // URL-level
    field("url", "/", "mobile", 2_300, 170, 0.06, daysAgo(2), { template: "page_v1" }),
    field("url", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "mobile", 4_300, 240, 0.12, daysAgo(2), { template: "course_landing_v2" }),
    field("url", "/blog/crm-cho-doanh-nghiep-nho/", "mobile", 2_200, 160, 0.04, daysAgo(2), { template: "blog_post_v3" }),
    field("url", "/khoa-hoc/minh-tri-kinh-doanh/", "mobile", null, null, null, daysAgo(2), { template: "course_landing_v2" }),
    field("url", "/blog/bang-kiem-tu-dong-hoa/", "mobile", null, null, null, daysAgo(2), { template: "blog_post_v3" }),
    field("url", "/", "desktop", 1_600, 90, 0.03, daysAgo(2), { template: "page_v1" }),
    field("url", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "desktop", 2_400, 130, 0.09, daysAgo(2), { template: "course_landing_v2" }),
    // Theo template (gộp các URL có field data)
    field("template", "/khoa-hoc/", "mobile", 4_100, 230, 0.11, daysAgo(2), { template: "course_landing_v2" }),
    field("template", "/blog/", "mobile", 2_250, 165, 0.05, daysAgo(2), { template: "blog_post_v3" }),
    field("template", "/", "mobile", 2_400, 180, 0.06, daysAgo(2), { template: "page_v1" }),
    // Lab (chẩn đoán, không thay field)
    lab("/khoa-hoc/ai-agent-cho-doanh-nghiep/", "mobile", 48, 5_200, 0.14, 820, LAB_MOBILE, daysAgo(1), "course_landing_v2"),
    lab("/blog/crm-cho-doanh-nghiep-nho/", "mobile", 86, 2_300, 0.03, 310, LAB_MOBILE, daysAgo(1), "blog_post_v3"),
    lab("/", "desktop", 94, 1_200, 0.02, 180, LAB_DESKTOP, daysAgo(1), "page_v1"),
    lab("/khoa-hoc/ai-agent-cho-doanh-nghiep/", "mobile", 61, 3_900, 0.12, 640, "Lighthouse 11 · mobile giả lập · 4G chậm · CPU x4 (máy chạy khác)", daysAgo(9), "course_landing_v2")
  );

  // ---------- Đề xuất liên kết nội bộ (S26, P06) ----------
  const lp = (id: string, source: string, target: string, anchor: string, before: string, after: string, relevance: number, reason: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, project_id: P.academy, site_id: S.academy, source_url: url(source), source_content_id: null, source_revision_id: null, block_id: "p3", paragraph_before: before, paragraph_after: after, anchor, target_url: url(target), target_indexable: true, relevance, reason, status: "proposed", batch_id: null, changeset_id: null, created_by: U.agent, created_at: daysAgo(1), version: 1, ...extra });
  push("link_proposals",
    lp("lp_auto_orphan", "/blog/tu-dong-hoa-ban-hang-bang-ai/", "/blog/bang-kiem-tu-dong-hoa/", "bảng kiểm 10 điểm trước khi tự động hoá",
      "Trước khi chọn công cụ, đội sales nên rà lại quy trình hiện tại để biết bước nào lặp lại nhiều nhất.",
      "Trước khi chọn công cụ, đội sales nên rà lại quy trình hiện tại theo [bảng kiểm 10 điểm trước khi tự động hoá] để biết bước nào lặp lại nhiều nhất.",
      0.91, "Trang mồ côi trong sitemap; đoạn nguồn nói đúng bước rà quy trình mà bảng kiểm hướng dẫn.", { source_content_id: "cnt_automation_sales", source_revision_id: "rev_auto_1", status: "approved", decided_by: U.lan, decision_reason: "Ngữ cảnh khớp, anchor mô tả đúng nội dung đích" }),
    lp("lp_crm_orphan", "/blog/crm-cho-doanh-nghiep-nho/", "/blog/bang-kiem-tu-dong-hoa/", "bảng kiểm tự động hoá",
      "Khi CRM đã có dữ liệu sạch, bước tiếp theo là xác định việc nào có thể tự động hoá.",
      "Khi CRM đã có dữ liệu sạch, bước tiếp theo là xác định việc nào có thể tự động hoá bằng [bảng kiểm tự động hoá].",
      0.78, "Nối trang mồ côi từ bài CRM có traffic ổn định.", { source_content_id: "cnt_crm_guide", source_revision_id: "rev_crm_1" }),
    lp("lp_prompt_orphan", "/blog/prompt-cho-chu-doanh-nghiep/", "/blog/bang-kiem-tu-dong-hoa/", "bảng kiểm tự động hoá",
      "Prompt tốt chỉ phát huy khi quy trình phía sau đã rõ ràng.",
      "Prompt tốt chỉ phát huy khi quy trình phía sau đã rõ ràng; xem [bảng kiểm tự động hoá] để rà từng bước.",
      0.64, "Bổ sung đường vào thứ hai cho trang mồ côi.", { source_content_id: "cnt_prompt_guide", source_revision_id: "rev_prompt_2" }),
    lp("lp_kpi_orphan", "/blog/kpi-okr-cho-sme/", "/blog/bang-kiem-tu-dong-hoa/", "bảng kiểm tự động hoá",
      "Chỉ số nên đo trước và sau khi thay đổi quy trình.",
      "Chỉ số nên đo trước và sau khi thay đổi quy trình, ví dụ khi áp dụng [bảng kiểm tự động hoá].",
      0.52, "Anchor giống hệt hai đề xuất khác: cần đa dạng hoá.", { source_content_id: "cnt_kpi_okr" }),
    lp("lp_ai_course", "/blog/lua-chon-ai-agent-phu-hop/", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "khoá học AI Agent theo dự án",
      "Nếu đội ngũ chưa từng triển khai agent, nên bắt đầu bằng một quy trình nhỏ có người phụ trách.",
      "Nếu đội ngũ chưa từng triển khai agent, nên bắt đầu bằng một quy trình nhỏ có người phụ trách, như cách làm trong [khoá học AI Agent theo dự án].",
      0.86, "Bài hướng dẫn dẫn sang landing cùng cụm; revision nguồn đã thay đổi sau khi đề xuất.", { source_content_id: "cnt_ai_agent", source_revision_id: "rev_ai_2" }),
    lp("lp_tag_noindex", "/blog/seo-cho-ai-search/", "/tag/ai/", "các bài về AI",
      "Chúng tôi tổng hợp thêm nhiều bài về AI cho doanh nghiệp.",
      "Chúng tôi tổng hợp thêm [các bài về AI] cho doanh nghiệp.",
      0.41, "Đích là trang tag đang noindex: không nên dẫn link ngữ cảnh.", { target_indexable: false, source_content_id: "cnt_seo_ai_search", source_revision_id: "rev_seo_1" }),
    lp("lp_old_event", "/blog/xay-he-thong-dai-ly/", "/tin-tuc/khai-giang-2019/", "lịch khai giảng",
      "Xem lịch khai giảng gần nhất để đăng ký.",
      "Xem [lịch khai giảng] gần nhất để đăng ký.",
      0.35, "Đích trả 404: phải chặn.", { target_indexable: false }),
    lp("lp_footer", "/lien-he/", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "AI Agent cho doanh nghiệp",
      "Liên hệ tư vấn khoá học.",
      "Liên hệ tư vấn [AI Agent cho doanh nghiệp].",
      0.4, "Chèn vào footer trang liên hệ: vùng template bị loại trừ.", { block_id: "footer" })
  );

  // ---------- Schema (S27) ----------
  const sd = (id: string, path: string, urlId: string, type: string, json: Record<string, unknown>, visible: Record<string, unknown>, status: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, site_id: S.academy, url: url(path), url_id: urlId, schema_type: type, json_ld: JSON.stringify(json, null, 2), visible_facts: visible, syntax: null, semantic: null, eligibility: null, status, template_version: "course_landing_v2", created_by: U.minh, created_at: daysAgo(3), updated_at: daysAgo(3), version: 1, changeset_id: null, ...extra });
  const courseAiVisible = { name: "Khoá AI Agent cho doanh nghiệp", description: "Học theo dự án trên quy trình thật", provider: "TAKI Academy" };
  push("schema_drafts",
    sd("sd_course_ai", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "url_course_ai", "Course", { "@context": "https://schema.org", "@type": "Course", name: courseAiVisible.name, description: courseAiVisible.description, provider: { "@type": "Organization", name: "TAKI Academy", sameAs: url("/") } }, courseAiVisible, "valid"),
    sd("sd_course_ai_rating", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "url_course_ai", "Course", { "@context": "https://schema.org", "@type": "Course", name: courseAiVisible.name, description: courseAiVisible.description, provider: { "@type": "Organization", name: "TAKI Academy" }, aggregateRating: { "@type": "AggregateRating", ratingValue: 4.9, reviewCount: 312 } }, courseAiVisible, "invalid", { created_by: U.agent, created_at: daysAgo(1), updated_at: daysAgo(1) }),
    sd("sd_course_minhtri", "/khoa-hoc/minh-tri-kinh-doanh/", "url_course_minhtri", "Course", { "@context": "https://schema.org", "@type": "Course", name: "Minh Trí Kinh Doanh", description: "Chương trình tư duy kinh doanh" }, { name: "Minh Trí Kinh Doanh", description: "Chương trình tư duy kinh doanh", provider: "TAKI Academy" }, "invalid"),
    sd("sd_blog_crm", "/blog/crm-cho-doanh-nghiep-nho/", "url_blog_crm", "BlogPosting", { "@context": "https://schema.org", "@type": "BlogPosting", headline: "CRM cho doanh nghiệp nhỏ", author: { "@type": "Person", name: "Vũ Đức Nam" }, datePublished: "2026-10-01" }, { headline: "CRM cho doanh nghiệp nhỏ", author: "Vũ Đức Nam", datePublished: "2026-10-01" }, "valid", { template_version: "blog_post_v3" })
  );

  // ---------- Migration và redirect (S28, P07) ----------
  push("migration_plans",
    { id: "mig_academy_khoa_hoc", tenant_id: tn, project_id: P.academy, site_id: S.academy, name: "Gom URL khoá học cũ và dọn tin tức 2019", kind: "url_restructure", status: "draft", backup_ref: "bk_redirects_20261128", staging_url: "https://staging.demo.taki.vn/", owner_user_id: U.minh, scheduled_at: "2026-12-05T15:00:00Z", validation: null, rollout: null, risk: "high", created_by: U.minh, created_at: daysAgo(4), updated_at: daysAgo(1), version: 3, target_host: null, changeset_ids: [] },
    { id: "mig_academy_https", tenant_id: tn, project_id: P.academy, site_id: S.academy, name: "Chuyển HTTP sang HTTPS (đã hoàn tất)", kind: "https", status: "completed", backup_ref: "bk_htaccess_20250310", staging_url: null, owner_user_id: U.duc, scheduled_at: "2025-03-10T16:00:00Z", validation: { ran_at: "2025-03-08T03:00:00.000Z", plan_version: 2, loops: [], chains: [], conflicts: [], target_errors: [], ok: true }, rollout: { completed_at: "2025-03-10T17:20:00.000Z", note: "Theo dõi 60 ngày, không thấy lỗi 5xx" }, risk: "critical", created_by: U.duc, created_at: "2025-03-01T03:00:00.000Z", updated_at: "2025-05-10T03:00:00.000Z", version: 2, target_host: null, changeset_ids: [] }
  );
  const rr = (id: string, plan: string, source: string, target: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, plan_id: plan, source: source.startsWith("http") ? source : url(source), target: target.startsWith("http") ? target : url(target), status_code: 301, traffic_28d: null, backlinks: null, check_status: "unchecked", check_detail: null, ...extra });
  push("redirect_rules",
    rr("rr_01", "mig_academy_khoa_hoc", "/khoa-hoc-ai/", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", { traffic_28d: 140, backlinks: 6 }),
    rr("rr_02", "mig_academy_khoa_hoc", "/khoa-hoc-ai-agent/", "/khoa-hoc/ai/", { traffic_28d: 35, backlinks: 2 }),
    rr("rr_03", "mig_academy_khoa_hoc", "/khoa-hoc/ai/", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", { traffic_28d: 12, backlinks: 0 }),
    rr("rr_04", "mig_academy_khoa_hoc", "/blog/chot-sale-cu/", "/blog/chot-sale-moi/", { traffic_28d: 20, backlinks: 1 }),
    rr("rr_05", "mig_academy_khoa_hoc", "/blog/chot-sale-moi/", "/blog/chot-sale-cu/", { traffic_28d: 4, backlinks: null }),
    rr("rr_06", "mig_academy_khoa_hoc", "/gioi-thieu-cu/", "/gioi-thieu/", { traffic_28d: 18, backlinks: 3 }),
    rr("rr_07", "mig_academy_khoa_hoc", "/gioi-thieu-cu/", "/lien-he/", { traffic_28d: 18, backlinks: 3 }),
    rr("rr_08", "mig_academy_khoa_hoc", "/blog/hoi-thao-2019/", "/tin-tuc/khai-giang-2019/", { traffic_28d: 2, backlinks: 4 }),
    rr("rr_09", "mig_academy_khoa_hoc", "/tin-tuc/", "/su-kien/", { traffic_28d: 60, backlinks: 9 }),
    rr("rr_https", "mig_academy_https", `http://${DOMAIN.academy}/`, url("/"), { traffic_28d: null, backlinks: null, check_status: "ok", check_detail: "Hợp lệ tại lần kiểm tra 08/03/2025" })
  );

  return t;
}
