/**
 * Fixtures bổ sung của nhóm màn G2 (xem docs/DEV_GUIDE.md). Chỉ nhóm G2 sửa file này.
 * Trả về các dòng cần chèn thêm theo bảng; extraOrder liệt kê bảng mới do migration 052_g2.sql tạo.
 *
 * S10: đồ thị chủ đề của demo.taki.vn (pillar, supporting, product, persona, entity, question, url, evidence).
 * S11: 3 đối thủ hư cấu do doanh nghiệp xác nhận; 7 snapshot SERP mẫu (có cặp cùng truy vấn khác thiết bị,
 *      cặp cùng phạm vi khác ngày, một truy vấn có 2 URL của site, một snapshot lỗi provider không có kết quả).
 * S13: một baseline lộ trình để đo trôi lịch.
 */
import { DOMAIN, P, S, T, U } from "../core";
import { daysAgo, type Row } from "../util";

export const extraOrder: string[] = ["research_runs", "cluster_mapping_versions", "roadmap_baselines"];

const own = (path: string) => `https://${DOMAIN.academy}${path}`;

export function tables(): Record<string, Row[]> {
  const t: Record<string, Row[]> = {};
  const push = (name: string, ...rows: Row[]) => { (t[name] ??= []).push(...rows); };
  const tn = T.taki;

  // ---------- S11 đối thủ (domain hư cấu) ----------
  const comp = (id: string, domain: string, name: string, by: string, note: string, tracked = true, days = 30) =>
    ({ id, tenant_id: tn, project_id: P.academy, domain, name, confirmed_by: by, note, tracked, created_at: daysAgo(days), version: 1 });
  push("competitors",
    comp("cmp_example", "example-competitor.vn", "Học viện Ví Dụ (hư cấu)", U.lan, "Đối thủ trực tiếp ở nhóm khoá học AI Agent"),
    comp("cmp_hocvien", "hocvien-ai-mau.vn", "Học viện AI Mẫu (hư cấu)", U.bao, "Cạnh tranh nhóm đào tạo doanh nghiệp", true, 25),
    comp("cmp_sme", "sme-training-mau.vn", "SME Training Mẫu (hư cấu)", U.lan, "Tạm ngừng theo dõi: khác phân khúc", false, 60)
  );

  // ---------- S11 snapshot SERP mẫu ----------
  const LICENSE = "Snapshot mẫu minh hoạ, chỉ dùng phân tích nội bộ";
  const snap = (id: string, query: string, keyword_id: string | null, device: string, capturedDaysAgo: number, features: string[], extra: Row = {}) =>
    ({ id, tenant_id: tn, project_id: P.academy, site_id: S.academy, keyword_id, query, engine: "google", locale: "vi-VN", geo: "Hà Nội, VN", device, provider: "serp_provider (mock)", license: LICENSE, features, status: "ok", error: null, captured_at: daysAgo(capturedDaysAgo), research_run_id: null, ...extra });
  push("serp_snapshots",
    snap("ss_course_m_1128", "khoá học ai agent", "kw_course_ai", "mobile", 1, ["video", "paa"]),
    snap("ss_course_d_1128", "khoá học ai agent", "kw_course_ai", "desktop", 1, ["paa"]),
    snap("ss_course_m_1121", "khoá học ai agent", "kw_course_ai", "mobile", 8, ["video"]),
    snap("ss_ai_la_gi_m_1128", "ai agent là gì", "kw_ai_agent_la_gi", "mobile", 1, ["ai_overview", "paa"]),
    snap("ss_crm_m_1128", "crm cho doanh nghiệp nhỏ", "kw_crm_sme", "mobile", 1, ["paa"]),
    snap("ss_sme_m_1128", "ai agent cho doanh nghiệp nhỏ", "kw_ai_agent_sme", "mobile", 1, ["paa"]),
    snap("ss_chon_err_1128", "chọn ai agent cho doanh nghiệp", "kw_chon_ai_agent", "mobile", 1, [], { status: "error", error: "Provider trả 503 cho truy vấn này (mock); không có kết quả", research_run_id: "rr_serp_err" })
  );
  type R = [number, string, string, string, string, string | null, string | null];
  const results = (snapshot: string, rows: R[]) =>
    rows.map(([rank, rank_type, domain, path, title, content_type, snippet]) => ({ id: `sr_${snapshot.slice(3)}_${rank}`, tenant_id: tn, snapshot_id: snapshot, rank, rank_type, url: `https://${domain}${path}`, domain, title, is_own: domain === DOMAIN.academy, content_type, snippet }));
  push("serp_results",
    ...results("ss_course_m_1128", [
      [1, "organic", "example-competitor.vn", "/khoa-hoc-ai-agent/", "Khoá học AI Agent thực chiến cho doanh nghiệp", "landing", "Lộ trình 6 tuần, có dự án trên quy trình thật của học viên."],
      [2, "video", "video-mau.vn", "/ai-agent-lam-viec-the-nao/", "Video: AI Agent làm việc thế nào", "video", "Video minh hoạ 8 phút."],
      [3, "organic", DOMAIN.academy, "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "Khoá AI Agent cho doanh nghiệp", "landing", "Học theo dự án trên quy trình thật của doanh nghiệp."],
      [4, "organic", "hocvien-ai-mau.vn", "/dao-tao-ai-agent/", "Đào tạo AI Agent cho đội ngũ", "landing", "Chương trình đào tạo nội bộ cho doanh nghiệp."],
      [5, "paa", "sme-training-mau.vn", "/hoi-dap/hoc-ai-agent-bao-lau/", "Học AI Agent mất bao lâu?", "faq", null],
      [6, "organic", "sme-training-mau.vn", "/ai-agent-cho-sme/", "AI Agent cho doanh nghiệp vừa và nhỏ", "article", "Hướng dẫn chọn và triển khai AI Agent cho SME."],
      [7, "organic", "blog-cong-nghe-mau.vn", "/ai-agent-la-gi/", "AI Agent là gì? Giải thích dễ hiểu", "article", "Khái niệm, ví dụ và giới hạn."]
    ]),
    ...results("ss_course_d_1128", [
      [1, "organic", "example-competitor.vn", "/khoa-hoc-ai-agent/", "Khoá học AI Agent thực chiến cho doanh nghiệp", "landing", "Lộ trình 6 tuần, có dự án trên quy trình thật của học viên."],
      [2, "organic", "hocvien-ai-mau.vn", "/dao-tao-ai-agent/", "Đào tạo AI Agent cho đội ngũ", "landing", "Chương trình đào tạo nội bộ cho doanh nghiệp."],
      [3, "paa", "sme-training-mau.vn", "/hoi-dap/hoc-ai-agent-bao-lau/", "Học AI Agent mất bao lâu?", "faq", null],
      [4, "organic", "sme-training-mau.vn", "/ai-agent-cho-sme/", "AI Agent cho doanh nghiệp vừa và nhỏ", "article", "Hướng dẫn chọn và triển khai AI Agent cho SME."],
      [5, "organic", "blog-cong-nghe-mau.vn", "/ai-agent-la-gi/", "AI Agent là gì? Giải thích dễ hiểu", "article", "Khái niệm, ví dụ và giới hạn."],
      [6, "organic", DOMAIN.academy, "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "Khoá AI Agent cho doanh nghiệp", "landing", "Học theo dự án trên quy trình thật của doanh nghiệp."]
    ]),
    ...results("ss_course_m_1121", [
      [1, "organic", "example-competitor.vn", "/khoa-hoc-ai-agent/", "Khoá học AI Agent thực chiến cho doanh nghiệp", "landing", "Lộ trình 6 tuần."],
      [2, "organic", "hocvien-ai-mau.vn", "/dao-tao-ai-agent/", "Đào tạo AI Agent cho đội ngũ", "landing", "Chương trình đào tạo nội bộ."],
      [3, "video", "video-mau.vn", "/ai-agent-lam-viec-the-nao/", "Video: AI Agent làm việc thế nào", "video", "Video minh hoạ 8 phút."],
      [4, "organic", DOMAIN.academy, "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "Khoá AI Agent cho doanh nghiệp", "landing", "Học theo dự án trên quy trình thật."],
      [5, "organic", "sme-training-mau.vn", "/ai-agent-cho-sme/", "AI Agent cho doanh nghiệp vừa và nhỏ", "article", "Hướng dẫn chọn AI Agent cho SME."]
    ]),
    ...results("ss_ai_la_gi_m_1128", [
      [1, "ai_overview_citation", "blog-cong-nghe-mau.vn", "/ai-agent-la-gi/", "AI Agent là gì? Giải thích dễ hiểu", "article", null],
      [2, "organic", "blog-cong-nghe-mau.vn", "/ai-agent-la-gi/", "AI Agent là gì? Giải thích dễ hiểu", "article", "Khái niệm, ví dụ và giới hạn."],
      [3, "paa", "example-competitor.vn", "/hoi-dap/ai-agent-khac-chatbot/", "AI Agent khác chatbot thế nào?", "faq", null],
      [4, "organic", "example-competitor.vn", "/blog/ai-agent-la-gi/", "AI Agent là gì và doanh nghiệp dùng vào đâu", "article", "Bảy ví dụ ứng dụng trong bán hàng và vận hành."],
      [5, "organic", "hocvien-ai-mau.vn", "/kien-thuc/ai-agent/", "Kiến thức nền về AI Agent", "article", "Tài liệu nhập môn."],
      [8, "organic", DOMAIN.academy, "/blog/lua-chon-ai-agent-phu-hop/", "Lựa chọn AI Agent phù hợp", "article", "Bốn câu hỏi giúp chủ doanh nghiệp chọn AI Agent theo quy trình thật."]
    ]),
    ...results("ss_crm_m_1128", [
      [1, "organic", "phan-mem-crm-mau.vn", "/crm-cho-sme/", "Phần mềm CRM cho doanh nghiệp nhỏ", "landing", "So sánh gói dịch vụ."],
      [2, "paa", "sme-training-mau.vn", "/hoi-dap/crm-la-gi/", "CRM là gì?", "faq", null],
      [3, "organic", "sme-training-mau.vn", "/crm-cho-doanh-nghiep-nho/", "Chọn CRM cho doanh nghiệp nhỏ", "article", "Tiêu chí chọn CRM."],
      [7, "organic", DOMAIN.academy, "/blog/crm-cho-doanh-nghiep-nho/", "CRM cho doanh nghiệp nhỏ: chọn theo quy trình bán hàng", "article", "Chọn CRM theo quy trình bán hàng thực tế."]
    ]),
    ...results("ss_sme_m_1128", [
      [1, "organic", "sme-training-mau.vn", "/ai-agent-cho-sme/", "AI Agent cho doanh nghiệp vừa và nhỏ", "article", "Hướng dẫn chọn và triển khai AI Agent cho SME."],
      [2, "paa", "example-competitor.vn", "/hoi-dap/sme-co-nen-dung-ai-agent/", "Doanh nghiệp nhỏ có nên dùng AI Agent?", "faq", null],
      [3, "organic", "example-competitor.vn", "/khoa-hoc-ai-agent/", "Khoá học AI Agent thực chiến cho doanh nghiệp", "landing", "Lộ trình 6 tuần."],
      [5, "organic", DOMAIN.academy, "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "Khoá AI Agent cho doanh nghiệp", "landing", "Học theo dự án trên quy trình thật."],
      [9, "organic", DOMAIN.academy, "/blog/lua-chon-ai-agent-phu-hop/", "Lựa chọn AI Agent phù hợp", "article", "Bốn câu hỏi giúp chủ doanh nghiệp chọn AI Agent."]
    ])
  );

  push("research_runs",
    { id: "rr_kw_1124", tenant_id: tn, project_id: P.academy, site_id: S.academy, kind: "keyword_research", provider: "keyword_provider (mock)", params: { seeds: ["crm"], locale: "vi-VN", max_results: 10 }, state: "done", estimated_minor: 2000, actual_minor: 1600, currency: "VND", budget_reservation_id: null, job_id: null, result: { suggestions: 8, created: 0, existing: 8, note: "Kết quả đã có trong kho; chỉ ghi thêm provenance" }, error: null, created_by: U.lan, created_at: daysAgo(5), finished_at: daysAgo(5) },
    { id: "rr_serp_err", tenant_id: tn, project_id: P.academy, site_id: S.academy, kind: "serp_capture", provider: "serp_provider (mock)", params: { query: "chọn ai agent cho doanh nghiệp", device: "mobile", geo: "Hà Nội, VN", locale: "vi-VN", engine: "google" }, state: "error", estimated_minor: 5000, actual_minor: 0, currency: "VND", budget_reservation_id: null, job_id: null, result: { snapshot_id: "ss_chon_err_1128" }, error: "Provider trả 503 cho truy vấn này (mock); đã hoàn toàn bộ phần giữ chỗ", created_by: U.lan, created_at: daysAgo(1), finished_at: daysAgo(1) }
  );

  // ---------- S10 đồ thị chủ đề ----------
  const topic = (id: string, type: string, name: string, coverage_state: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, project_id: P.academy, site_id: S.academy, locale: "vi-VN", type, name, reader_goal: null, business_goal: null, intent: null, cluster_id: null, primary_url: null, coverage_state, quality_state: null, source: "Bản đồ chủ đề do Content Strategist lập", version: 1, created_at: daysAgo(30), updated_at: daysAgo(3), ...extra });
  push("topics",
    topic("tp_pillar_ai", "pillar", "AI cho doanh nghiệp", "planned", { intent: "informational", reader_goal: "Hiểu AI giúp gì cho vận hành và bán hàng của SME", business_goal: "Dẫn người đọc tới các khoá học AI", quality_state: "Chưa có trang pillar" }),
    topic("tp_sup_agent", "supporting", "Tìm hiểu và chọn AI Agent", "drafted", { intent: "informational", cluster_id: "cl_ai_agent_learn", primary_url: own("/blog/lua-chon-ai-agent-phu-hop/"), reader_goal: "Biết cách chọn AI Agent theo quy trình thật", business_goal: "Tạo lead tư vấn chọn AI Agent", quality_state: "Đang viết lại" }),
    topic("tp_sup_agent_buy", "supporting", "Khoá học AI Agent", "published", { intent: "commercial", cluster_id: "cl_ai_agent_buy", primary_url: own("/khoa-hoc/ai-agent-cho-doanh-nghiep/"), reader_goal: "So sánh và đăng ký khoá học", business_goal: "Đăng ký khoá AI Agent" }),
    topic("tp_sup_crm", "supporting", "CRM cho SME", "published", { intent: "commercial", cluster_id: "cl_crm", primary_url: own("/blog/crm-cho-doanh-nghiep-nho/"), quality_state: "Tốt" }),
    topic("tp_sup_sales", "supporting", "Tự động hoá bán hàng", "drafted", { intent: "informational", cluster_id: "cl_sales_auto", primary_url: own("/blog/tu-dong-hoa-ban-hang-bang-ai/"), quality_state: "Đang xuất bản, chưa xác minh" }),
    topic("tp_sup_kpi", "supporting", "KPI và OKR", "published", { intent: "informational", cluster_id: "cl_kpi", primary_url: own("/blog/kpi-okr-cho-sme/"), quality_state: "Cần làm mới (dữ liệu 2024)" }),
    topic("tp_sup_prompt", "supporting", "Prompt cho chủ doanh nghiệp", "published", { intent: "informational", primary_url: own("/blog/prompt-cho-chu-doanh-nghiep/") }),
    topic("tp_product_ai", "product", "Khoá AI Agent cho doanh nghiệp", "published", { intent: "commercial", primary_url: own("/khoa-hoc/ai-agent-cho-doanh-nghiep/") }),
    topic("tp_product_minhtri", "product", "Minh Trí Kinh Doanh", "published", { intent: "commercial", primary_url: own("/khoa-hoc/minh-tri-kinh-doanh/"), quality_state: "Claim giá đang mâu thuẫn" }),
    topic("tp_persona_sme", "persona", "Chủ doanh nghiệp SME 10-50 nhân sự", "drafted", { reader_goal: "Giảm việc tay, tăng lead đủ chuẩn" }),
    topic("tp_entity_agent", "entity", "AI Agent (khái niệm)", "published"),
    topic("tp_entity_crm", "entity", "CRM", "published"),
    topic("tp_q_agent_la_gi", "question", "AI agent là gì?", "missing", { intent: "informational", quality_state: "Đang được phục vụ bởi bài chọn AI Agent (trộn intent)" }),
    topic("tp_q_chon", "question", "Chọn AI Agent theo quy trình nào?", "drafted", { intent: "commercial" }),
    topic("tp_q_zalo", "question", "Agent Zalo cho spa có hiệu quả không?", "missing", { intent: "commercial", quality_state: "Thiếu bằng chứng được phép công bố" }),
    topic("tp_url_case", "url", "/blog/case-study-chuoi-spa/", "drafted", { primary_url: own("/blog/case-study-chuoi-spa/") }),
    topic("tp_evidence_case", "evidence", "Case chuỗi spa (chờ xác minh)", "planned", { source: "Tài liệu nội bộ, chưa được phép công bố" }),
    topic("tp_sup_agent_en", "supporting", "AI Agent for SMEs", "published", { locale: "en-US", intent: "commercial", primary_url: own("/en/ai-agent-for-sme/") })
  );
  const edge = (from: string, to: string, relation: string, reason: string) => ({ id: `te_${from.slice(3)}_${to.slice(3)}_${relation}`, tenant_id: tn, from_topic_id: from, to_topic_id: to, relation, source: "user", reason, created_at: daysAgo(20) });
  push("topic_edges",
    edge("tp_sup_agent", "tp_pillar_ai", "supports", "Cụm hướng dẫn chọn AI Agent nuôi pillar"),
    edge("tp_sup_agent_buy", "tp_pillar_ai", "supports", "Landing khoá học là đích thương mại của pillar"),
    edge("tp_sup_crm", "tp_pillar_ai", "supports", "CRM là bước nền trước khi tự động hoá"),
    edge("tp_sup_sales", "tp_pillar_ai", "supports", "Ứng dụng AI trong bán hàng"),
    edge("tp_sup_kpi", "tp_pillar_ai", "supports", "Đo hiệu quả khi đưa AI vào vận hành"),
    edge("tp_sup_prompt", "tp_pillar_ai", "supports", "Kỹ năng dùng AI hằng ngày cho chủ doanh nghiệp"),
    edge("tp_q_agent_la_gi", "tp_sup_agent", "prerequisite", "Hiểu khái niệm trước khi chọn giải pháp"),
    edge("tp_q_chon", "tp_sup_agent", "supports", "Câu hỏi chính của người đang chọn"),
    edge("tp_entity_agent", "tp_sup_agent", "supports", "Thực thể trung tâm của cụm"),
    edge("tp_entity_crm", "tp_sup_crm", "supports", "Thực thể trung tâm của cụm CRM"),
    edge("tp_sup_agent", "tp_product_ai", "links_to", "Bài hướng dẫn dẫn tới landing khoá học"),
    edge("tp_sup_agent_buy", "tp_sup_agent", "compares", "So sánh tự học và học theo chương trình"),
    edge("tp_product_ai", "tp_persona_sme", "solves", "Khoá học giải bài toán vận hành của chủ SME"),
    edge("tp_product_minhtri", "tp_persona_sme", "solves", "Chương trình chiến lược cho chủ doanh nghiệp"),
    edge("tp_q_zalo", "tp_sup_sales", "supports", "Tình huống cụ thể của tự động hoá bán hàng"),
    edge("tp_evidence_case", "tp_q_zalo", "supports", "Bằng chứng cho câu hỏi Zalo spa (chưa xác minh)"),
    edge("tp_url_case", "tp_sup_sales", "links_to", "Case study liên kết về cụm tự động hoá")
  );

  // ---------- S13 baseline lộ trình ----------
  push("roadmap_baselines", {
    id: "rb_nov_1119", tenant_id: tn, project_id: P.academy, name: "Baseline tuần 47", note: "Chốt sau họp kế hoạch 19/11",
    snapshot: [
      { id: "wi_lcp", due_date: "2026-12-02", state: "planned", estimate_hours: 12 },
      { id: "wi_lcp_verify", due_date: "2026-12-30", state: "planned", estimate_hours: 2 },
      { id: "wi_price_confirm", due_date: "2026-11-28", state: "planned", estimate_hours: 1 },
      { id: "wi_refresh_minhtri", due_date: "2026-12-05", state: "planned", estimate_hours: 10 },
      { id: "wi_expert_minhtri", due_date: "2026-12-09", state: "planned", estimate_hours: 2 },
      { id: "wi_brief_split", due_date: "2026-12-05", state: "planned", estimate_hours: 4 },
      { id: "wi_write_ai_agent", due_date: "2026-12-03", state: "in_progress", estimate_hours: 6 }
    ],
    item_count: 7, locked_by: U.lan, created_at: daysAgo(10)
  });

  return t;
}
