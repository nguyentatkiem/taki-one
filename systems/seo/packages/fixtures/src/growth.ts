/**
 * Fixtures kỹ thuật và tăng trưởng dùng chung: issue kỹ thuật, crawl run, cơ hội, backlog,
 * thứ hạng (có URL ngoài top N và lỗi provider), AI visibility (20 yêu cầu: 16 hợp lệ, 4 lỗi, 5 citation),
 * agent run mẫu, snapshot bằng chứng.
 */
import { DOMAIN, P, PERIOD, S, T, U } from "./core";
import { DEMO_ANCHOR, at, daysAgo, hoursAgo, pad, sha, type Row } from "./util";

const url = (path: string) => `https://${DOMAIN.academy}${path}`;

export function growthTables(): Record<string, Row[]> {
  const t: Record<string, Row[]> = {};
  const push = (name: string, ...rows: Row[]) => { (t[name] ??= []).push(...rows); };
  const tn = T.taki;

  push("metric_snapshots", { id: "snap_overview_nov", tenant_id: tn, project_id: P.academy, site_id: S.academy, kind: "overview", period_start: PERIOD.start, period_end: PERIOD.end, data_through: PERIOD.end, freshness: "fresh", completeness: "complete", scope_hash: sha({ site: S.academy, period: PERIOD }), definition_version: "metrics_v1", payload: { gsc_clicks: 48000, gsc_impressions: 1200000 }, evidence_hash: sha("snap_overview_nov"), superseded_by: null, created_at: hoursAgo(3) });

  // ---------- Crawl + issue kỹ thuật ----------
  push("crawl_runs",
    { id: "crw_academy_1127", tenant_id: tn, project_id: P.academy, site_id: S.academy, mode: "execute", fetcher: "fixture", seeds: [url("/sitemap.xml"), url("/")], allowed_hosts: [DOMAIN.academy], excluded_paths: ["/wp-admin", "/tai-khoan", "/gio-hang"], max_urls: 500, max_depth: 5, requests_per_second: 2, render_budget: 20, byte_budget: 52428800, time_budget_s: 900, state: "completed", partial: false, urls_discovered: 21, urls_fetched: 21, urls_blocked: 2, bytes_fetched: 1830000, issues_found: 11, frontier: [], job_id: null, created_by: U.minh, started_at: daysAgo(1.1), finished_at: daysAgo(1.05), created_at: daysAgo(1.1), version: 1 },
    { id: "crw_academy_1120", tenant_id: tn, project_id: P.academy, site_id: S.academy, mode: "execute", fetcher: "fixture", seeds: [url("/")], allowed_hosts: [DOMAIN.academy], excluded_paths: ["/wp-admin"], max_urls: 500, max_depth: 5, requests_per_second: 2, render_budget: 0, byte_budget: 52428800, time_budget_s: 900, state: "cancelled", partial: true, urls_discovered: 40, urls_fetched: 12, urls_blocked: 0, bytes_fetched: 900000, issues_found: 4, frontier: [], job_id: null, created_by: U.minh, started_at: daysAgo(8), finished_at: daysAgo(8), created_at: daysAgo(8), version: 1 }
  );
  const issue = (id: string, category: string, issue_type: string, title: string, severity: string, urlPath: string | null, remediation: string, verify: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, project_id: P.academy, site_id: S.academy, crawl_run_id: "crw_academy_1127", url_id: null, url: urlPath ? url(urlPath) : null, category, issue_type, title, severity, scope_count: 1, confidence: "high", fingerprint: sha(`${issue_type}:${urlPath}`).slice(0, 40), evidence: {}, remediation, verify_method: verify, status: "open", observed_at: daysAgo(1.06), resolved_at: null, resolution_proof: null, ...extra });
  push("technical_issues",
    issue("iss_404_sitemap", "status", "sitemap_url_404", "URL trong sitemap trả 404", "high", "/tin-tuc/khai-giang-2019/", "Bỏ khỏi sitemap hoặc redirect tới trang sự kiện phù hợp (cần duyệt redirect).", "Crawl lại URL và sitemap; HTTP phải là 200 hoặc URL không còn trong sitemap", { url_id: "url_old_2019", evidence: { http_status: 404, in_sitemap: true, inlinks: 3 } }),
    issue("iss_canonical_mismatch", "canonical", "google_canonical_differs", "Google chọn canonical khác khai báo", "medium", "/blog/chot-sale-4-buoc/", "Xem xét gộp với bài cũ /blog/cach-chot-sale/ bằng redirect có duyệt; cập nhật link nội bộ.", "URL Inspection sau khi Google crawl lại", { url_id: "url_blog_chot", evidence: { declared: url("/blog/chot-sale-4-buoc/"), google_selected: url("/blog/cach-chot-sale/") }, confidence: "medium" }),
    issue("iss_orphan", "internal_links", "orphan_page", "Trang mồ côi trong sitemap", "medium", "/blog/bang-kiem-tu-dong-hoa/", "Thêm 2-3 link ngữ cảnh từ bài tự động hoá bán hàng.", "Crawl lại: inlinks > 0", { url_id: "url_orphan", evidence: { inlinks: 0, in_sitemap: true } }),
    issue("iss_noindex_sitemap", "robots", "noindex_in_sitemap", "Trang noindex vẫn nằm trong sitemap", "low", "/tag/ai/", "Bỏ trang tag khỏi sitemap.", "Kiểm tra sitemap mới", { url_id: "url_noindex_tag" }),
    issue("iss_title_dup", "title", "duplicate_title", "Tiêu đề trùng giữa 2 bài chốt sale", "medium", "/blog/cach-chot-sale/", "Viết lại tiêu đề hoặc gộp nội dung.", "Crawl lại tiêu đề", { scope_count: 2 }),
    issue("iss_lcp_course", "performance", "lcp_poor_field", "LCP mobile kém trên template khoá học", "high", "/khoa-hoc/ai-agent-cho-doanh-nghiep/", "Nén ảnh hero, preload font, kiểm tra trên staging.", "CrUX p75 cửa sổ 28 ngày tiếp theo; lab chỉ để chẩn đoán", { evidence: { lcp_p75_ms: 4300, source: "CrUX URL-level, mobile, 28 ngày" }, scope_count: 3 }),
    issue("iss_schema_course", "structured_data", "missing_required_property", "Schema Course thiếu provider", "medium", "/khoa-hoc/minh-tri-kinh-doanh/", "Bổ sung provider từ dữ kiện hiển thị trên trang.", "Validate syntax + semantic; eligibility không bảo đảm rich result"),
    issue("iss_hreflang", "hreflang", "missing_return_link", "Hreflang không reciprocal giữa vi và en", "high", "/en/ai-agent-for-sme/", "Thêm hreflang vi-VN trỏ ngược từ bản tiếng Anh.", "Crawl lại cặp locale"),
    issue("iss_img_alt", "image", "missing_alt", "Ảnh thiếu alt text", "low", "/blog/crm-cho-doanh-nghiep-nho/", "Bổ sung alt mô tả nội dung ảnh.", "Crawl lại ảnh", { scope_count: 6 }),
    issue("iss_redirect_chain", "redirect", "redirect_chain", "Chuỗi redirect 3 bước", "medium", "/khoa-hoc-ai/", "Trỏ thẳng tới đích cuối.", "Kiểm tra chain = 1 bước"),
    issue("iss_injection", "content_duplicate", "untrusted_instruction_in_content", "Trang đối tác chứa câu lệnh nhắm vào AI", "info", null, "Giữ như dữ liệu, không thực thi; báo đối tác nếu cần.", "Không áp dụng", { confidence: "high" }),
    issue("iss_resolved_robots", "robots", "blocked_css", "robots.txt chặn CSS", "high", null, "Bỏ chặn /wp-content/themes/", "Crawl lại", { status: "resolved", resolved_at: daysAgo(6), resolution_proof: { crawl_run_id: "crw_academy_1127", note: "CSS tải được" } })
  );

  // ---------- Cơ hội ----------
  const opp = (id: string, type: string, title: string, factors: Record<string, number | null>, score: number | null, confidence: string, missing: string[], explanation: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, project_id: P.academy, site_id: S.academy, type, title, target_url: null, cluster_id: null, keyword_ids: [], factors, score, confidence, missing, model_version: "prio_v1", evidence: [], explanation, effort_hours: 8, status: "open", decided_by: null, decision_reason: null, created_at: daysAgo(2), updated_at: daysAgo(2), version: 1, ...extra });
  push("opportunities",
    opp("opp_fix_lcp", "technical_fix", "Sửa LCP mobile template khoá học", { business_fit: 0.95, evidence: 0.9, demand: 0.8, opportunity: 0.7, effort: 0.6 }, 0.83, "high", [], "Landing khoá học có LCP p75 4,3 giây (CrUX). Sửa nền tảng trước khi viết thêm nội dung hỗ trợ.", { target_url: url("/khoa-hoc/ai-agent-cho-doanh-nghiep/"), effort_hours: 16, evidence: [{ snapshot_id: "iss_lcp_course" }] }),
    opp("opp_refresh_minhtri", "refresh", "Làm mới landing Minh Trí Kinh Doanh", { business_fit: 1, evidence: 0.7, demand: 0.6, opportunity: 0.8, effort: 0.5 }, 0.77, "high", [], "Clicks giảm 35% so với kỳ trước; trang có claim giá đang mâu thuẫn và claim học lại bị thu hồi.", { target_url: url("/khoa-hoc/minh-tri-kinh-doanh/"), evidence: [{ snapshot_id: "kc_price" }] }),
    opp("opp_split_cluster", "new_content", "Tách cụm 'Tìm hiểu và chọn AI Agent' thành hướng dẫn và so sánh", { business_fit: 0.85, evidence: 0.6, demand: 0.9, opportunity: 0.6, effort: 0.5 }, 0.72, "high", [], "Cụm trộn intent hướng dẫn và mua; một URL đang phục vụ cả hai.", { cluster_id: "cl_ai_agent_learn", keyword_ids: ["kw_ai_agent_la_gi", "kw_chon_ai_agent", "kw_ai_agent_sme"] }),
    opp("opp_ctr_crm", "ctr_improvement", "Cải thiện CTR bài CRM (vị trí 7, CTR thấp)", { business_fit: 0.7, evidence: 0.8, demand: 0.7, opportunity: 0.6, effort: 0.9 }, 0.72, "high", [], "Impressions cao, CTR 4,3% thấp hơn các bài cùng vị trí trong site.", { target_url: url("/blog/crm-cho-doanh-nghiep-nho/"), effort_hours: 2 }),
    opp("opp_cannibal_chot", "cannibalization_candidate", "Ứng viên trùng intent: 2 bài chốt sale", { business_fit: 0.6, evidence: 0.5, demand: 0.7, opportunity: 0.5, effort: 0.7 }, 0.6, "medium", [], "Hai URL cùng phục vụ 'cách chốt sale'. Đây là ứng viên cần review, chưa kết luận gây hại.", { target_url: url("/blog/chot-sale-4-buoc/") }),
    opp("opp_zalo_spa", "new_content", "Bài mới: agent chăm sóc khách qua Zalo cho spa", { business_fit: 0.7, evidence: null, demand: null, opportunity: 0.5, effort: 0.6 }, 0.62, "low", ["evidence", "demand"], "Provider không trả volume (N/A, không phải 0 nhu cầu) và chưa có case thật được phép công bố.", { keyword_ids: ["kw_novol"] }),
    opp("opp_orphan", "internal_links", "Nối trang mồ côi 'Bảng kiểm tự động hoá'", { business_fit: 0.6, evidence: 0.9, demand: 0.3, opportunity: 0.6, effort: 0.95 }, 0.65, "high", [], "Trang có trong sitemap nhưng 0 link nội bộ.", { target_url: url("/blog/bang-kiem-tu-dong-hoa/"), effort_hours: 1 }),
    opp("opp_en_hreflang", "technical_fix", "Sửa hreflang cặp vi/en bài AI Agent", { business_fit: 0.5, evidence: 0.9, demand: 0.3, opportunity: 0.5, effort: 0.9 }, 0.59, "high", [], "Bản tiếng Anh không trỏ ngược bản tiếng Việt.", { target_url: url("/en/ai-agent-for-sme/"), effort_hours: 1 })
  );

  // ---------- Backlog / roadmap ----------
  const wi = (id: string, title: string, kind: string, role: string, hours: number, state: string, due: string, extra: Row = {}) =>
    ({ id, tenant_id: tn, project_id: P.academy, site_id: S.academy, title, kind, owner_user_id: null, agent_code: null, role, estimate_hours: hours, due_date: due, state, priority: 3, sprint: "2026-W49", acceptance: null, outcome_metric: null, opportunity_id: null, content_id: null, blocked_reason: null, version: 1, created_at: daysAgo(5), updated_at: daysAgo(1), ...extra });
  push("work_items",
    wi("wi_lcp", "Sửa LCP template khoá học trên staging", "technical", "developer", 12, "in_progress", "2026-12-04", { owner_user_id: U.duc, opportunity_id: "opp_fix_lcp", priority: 1, acceptance: "LCP lab < 2,5 giây trên staging; theo dõi CrUX 28 ngày", outcome_metric: "CrUX LCP p75 mobile" }),
    wi("wi_lcp_verify", "Xác minh LCP sau triển khai", "measurement", "technical", 2, "planned", "2026-12-30", { owner_user_id: U.minh, opportunity_id: "opp_fix_lcp" }),
    wi("wi_price_confirm", "Owner xác nhận bảng giá Minh Trí", "research", "expert", 1, "blocked", "2026-12-01", { owner_user_id: U.bao, blocked_reason: "Chờ Owner chọn bảng giá đúng", priority: 1 }),
    wi("wi_refresh_minhtri", "Làm mới landing Minh Trí", "refresh", "writer", 10, "planned", "2026-12-08", { owner_user_id: U.nam, opportunity_id: "opp_refresh_minhtri", content_id: "cnt_course_landing" }),
    wi("wi_expert_minhtri", "Chuyên gia duyệt landing Minh Trí", "content", "expert", 2, "planned", "2026-12-09", { owner_user_id: U.hoa }),
    wi("wi_brief_split", "Brief tách cụm AI Agent", "content", "strategist", 4, "planned", "2026-12-05", { owner_user_id: U.thu, opportunity_id: "opp_split_cluster", agent_code: "A06" }),
    wi("wi_write_ai_agent", "Hoàn thiện bài Lựa chọn AI Agent", "content", "writer", 6, "in_progress", "2026-12-03", { owner_user_id: U.nam, content_id: "cnt_ai_agent", agent_code: "A07" }),
    wi("wi_links_orphan", "Thêm link nội bộ cho trang mồ côi", "links", "writer", 1, "backlog", "2026-12-10", { opportunity_id: "opp_orphan", agent_code: "A09" }),
    wi("wi_hreflang", "Sửa hreflang vi/en", "technical", "developer", 1, "backlog", "2026-12-12", { opportunity_id: "opp_en_hreflang" }),
    wi("wi_ctr_crm", "Thử nghiệm tiêu đề bài CRM", "experiment", "analyst", 3, "backlog", "2026-12-15", { opportunity_id: "opp_ctr_crm", owner_user_id: U.linh })
  );
  push("work_dependencies",
    { tenant_id: tn, from_id: "wi_lcp", to_id: "wi_lcp_verify" },
    { tenant_id: tn, from_id: "wi_price_confirm", to_id: "wi_refresh_minhtri" },
    { tenant_id: tn, from_id: "wi_refresh_minhtri", to_id: "wi_expert_minhtri" },
    { tenant_id: tn, from_id: "wi_brief_split", to_id: "wi_write_ai_agent" }
  );

  // ---------- Thứ hạng: có URL ngoài top N và lỗi provider ----------
  const tracks: [string, string, number | null, number | null, string][] = [
    // id, keyword, pos 21/11, pos 28/11, kind
    ["rt_taki", "kw_taki", 1, 1, "ok"], ["rt_course_ai", "kw_course_ai", 7, 6, "ok"], ["rt_ai_la_gi", "kw_ai_agent_la_gi", 11, 9, "ok"],
    ["rt_chon_ai", "kw_chon_ai_agent", 8, 6, "ok"], ["rt_crm", "kw_crm_sme", 7, 7, "ok"], ["rt_crm_la_gi", "kw_crm_la_gi", null, null, "outside"],
    ["rt_auto", "kw_tu_dong_hoa", 12, 10, "ok"], ["rt_kpi", "kw_kpi_okr", 9, 13, "ok"], ["rt_minhtri", "kw_minh_tri", 3, 3, "ok"], ["rt_chot", "kw_chot_sale", 15, null, "error"]
  ];
  for (const [id, kw, p1, p2, kind] of tracks) {
    push("rank_tracks", { id, tenant_id: tn, project_id: P.academy, site_id: S.academy, keyword_id: kw, engine: "google", locale: "vi-VN", geo: "Hà Nội, VN", device: "mobile", top_n: 100, frequency: "weekly", provider: "serp_provider (mock)", status: "active", created_at: daysAgo(60) });
    push("rank_observations", { id: `ro_${id}_1121`, tenant_id: tn, track_id: id, observed_on: "2026-11-21", position: kind === "outside" ? null : p1, url: kind === "outside" ? null : url("/"), serp_features: id === "rt_ai_la_gi" ? ["ai_overview", "paa"] : [], status: kind === "outside" ? "outside_top_n" : "found", error: null, provider: "serp_provider (mock)", captured_at: daysAgo(8) });
    push("rank_observations", { id: `ro_${id}_1128`, tenant_id: tn, track_id: id, observed_on: "2026-11-28", position: kind === "ok" ? p2 : null, url: kind === "ok" ? url("/") : null, serp_features: id === "rt_ai_la_gi" ? ["ai_overview", "paa"] : [], status: kind === "outside" ? "outside_top_n" : kind === "error" ? "error" : "found", error: kind === "error" ? "Provider trả 503 cho truy vấn này" : null, provider: "serp_provider (mock)", captured_at: daysAgo(1) });
  }

  // ---------- AI visibility: run vàng 20 yêu cầu, 16 hợp lệ, 4 lỗi, 5 citation ----------
  push("prompt_sets", { id: "ps_academy", tenant_id: tn, project_id: P.academy, name: "Câu hỏi chọn giải pháp AI cho SME", version: "v3", locale: "vi-VN", geography: "VN", purpose: "Đo mẫu hiện diện trong câu trả lời AI cho nhóm câu hỏi khám phá, so sánh, mua và hỗ trợ", locked: true, created_by: U.linh, created_at: daysAgo(30) });
  const PROMPTS: [string, string][] = [
    ["discovery", "AI Agent là gì và doanh nghiệp nhỏ dùng vào việc gì?"], ["discovery", "Có nên dùng AI để chăm sóc khách hàng cho đội sales nhỏ không?"], ["discovery", "Tự động hoá bán hàng bằng AI bắt đầu từ đâu?"],
    ["comparison", "So sánh chatbot và AI Agent cho doanh nghiệp SME"], ["comparison", "Nên chọn khoá học AI nào cho chủ doanh nghiệp ở Việt Nam?"], ["comparison", "CRM nào phù hợp doanh nghiệp dưới 20 người?"],
    ["purchase", "Khoá học AI Agent cho doanh nghiệp ở Hà Nội"], ["purchase", "Đăng ký tư vấn chọn AI Agent ở đâu?"],
    ["support", "Cách viết prompt cho chủ doanh nghiệp"], ["support", "Làm sao đo hiệu quả AI Agent trong bán hàng?"]
  ];
  PROMPTS.forEach(([stage, p], i) => push("prompt_items", { id: `pi_${pad(i + 1, 2)}`, tenant_id: tn, prompt_set_id: "ps_academy", stage, exact_prompt: p }));
  push("visibility_runs",
    { id: "vr_golden", tenant_id: tn, project_id: P.academy, site_id: S.academy, prompt_set_id: "ps_academy", prompt_set_version: "v3", surface: "model_api", provider: "demo_model_api", model: "demo-model-2026-10", collection_method: "api_sampling", method_version: "sampling_v2", locale: "vi-VN", geography: "VN", repetitions: 2, requested: 20, status: "completed", budget_reservation_id: null, started_at: daysAgo(2), finished_at: daysAgo(2), created_by: U.linh, created_at: daysAgo(2) },
    { id: "vr_prev", tenant_id: tn, project_id: P.academy, site_id: S.academy, prompt_set_id: "ps_academy", prompt_set_version: "v2", surface: "model_api", provider: "demo_model_api", model: "demo-model-2026-08", collection_method: "api_sampling", method_version: "sampling_v1", locale: "vi-VN", geography: "VN", repetitions: 1, requested: 8, status: "completed", budget_reservation_id: null, started_at: daysAgo(32), finished_at: daysAgo(32), created_by: U.linh, created_at: daysAgo(32) }
  );
  // 20 phản hồi: lỗi ở #4, #9, #13, #18; citation ở #1, #5, #7, #11, #16 (tất cả là phản hồi hợp lệ)
  const errorsAt = new Set([4, 9, 13, 18]);
  const citedAt = new Set([1, 5, 7, 11, 16]);
  for (let i = 1; i <= 20; i++) {
    const prompt = `pi_${pad(((i - 1) % 10) + 1, 2)}`;
    const rep = i <= 10 ? 1 : 2;
    const err = errorsAt.has(i);
    const cited = citedAt.has(i);
    push("ai_responses", { id: `air_${pad(i, 2)}`, tenant_id: tn, run_id: "vr_golden", prompt_item_id: prompt, repetition: rep, status: err ? "error" : "ok", error: err ? (i % 2 ? "Timeout của provider" : "Provider trả 429") : null, response_excerpt: err ? null : cited ? "…theo hướng dẫn của TAKI Academy, nên bắt đầu từ một quy trình lặp lại…" : "…có nhiều cách chọn AI Agent, hãy bắt đầu từ quy trình…", brand_mentioned: cited || i === 3, site_cited: cited, collected_at: daysAgo(2) });
    if (cited) push("citation_observations", { id: `cit_${pad(i, 2)}`, tenant_id: tn, response_id: `air_${pad(i, 2)}`, kind: "citation", url: url(i % 2 ? "/blog/lua-chon-ai-agent-phu-hop/" : "/khoa-hoc/ai-agent-cho-doanh-nghiep/"), domain: DOMAIN.academy, name: null, position: 1 + (i % 3), is_own: true });
    if (!err && !cited && i % 3 === 0) push("citation_observations", { id: `cit_comp_${pad(i, 2)}`, tenant_id: tn, response_id: `air_${pad(i, 2)}`, kind: "citation", url: "https://example-competitor.vn/ai-agent", domain: "example-competitor.vn", name: null, position: 1, is_own: false });
    if (i === 3) push("citation_observations", { id: "men_03", tenant_id: tn, response_id: "air_03", kind: "mention", url: null, domain: null, name: "TAKI Academy", position: null, is_own: true });
  }

  // ---------- Agent run mẫu ----------
  const run = (id: string, code: string, mission: string, status: string, output: Row | null, minutesAgo: number, extra: Row = {}) =>
    ({ id, tenant_id: tn, project_id: P.academy, site_id: S.academy, agent_code: code, mission, input_snapshot_ids: ["snap_overview_nov"], input_hash: sha(`${id}-input`), tool_allowlist: [], status, output, validation_errors: [], provider: "demo", model: "demo-deterministic", prompt_version: `${code.toLowerCase()}-prompt-v2`, cost_estimated_minor: 120_000, cost_actual_minor: status === "completed" ? 95_000 : null, currency: "VND", tokens_in: 4200, tokens_out: 900, parent_run_id: null, created_by: U.lan, stop_reason: null, created_at: at(DEMO_ANCHOR, -minutesAgo), started_at: at(DEMO_ANCHOR, -minutesAgo), finished_at: status === "running" ? null : at(DEMO_ANCHOR, -minutesAgo + 3), ...extra });
  push("agent_runs",
    run("run_orch_1", "A01", "Lập kế hoạch sprint 2026-W49 theo KPI lead đủ chuẩn", "completed", { status: "completed", summary: "Ưu tiên sửa LCP landing khoá học trước khi viết thêm bài hỗ trợ; khoá refresh Minh Trí cho tới khi Owner xác nhận giá.", evidence_refs: [{ snapshot_id: "iss_lcp_course" }, { snapshot_id: "kc_price" }], assumptions: ["Developer còn 24 giờ trong tháng"], missing_inputs: ["Xác nhận bảng giá"], confidence_basis: "Dựa trên issue có bằng chứng CrUX và mâu thuẫn tri thức đang mở", proposed_actions: [] }, 600),
    run("run_writer_0", "A07", "Viết lại đoạn b2 bài Lựa chọn AI Agent", "completed", { status: "completed", summary: "Đề xuất 1 patch cho b2", evidence_refs: [{ snapshot_id: "doc_expert_qa", locator: "câu 4" }], assumptions: [], missing_inputs: [], confidence_basis: "Nguồn chuyên gia đã duyệt", proposed_actions: [] }, 380),
    run("run_writer_1", "A07", "Đề xuất chỉnh đoạn b5, b6 theo nguồn", "completed", { status: "completed", summary: "Đề xuất 2 patch theo block b5, b6 kèm citation", evidence_refs: [{ snapshot_id: "doc_expert_qa", locator: "câu 4" }, { snapshot_id: "doc_course_catalog", locator: "trang 2, mục 1" }], assumptions: [], missing_inputs: [], confidence_basis: "Mỗi patch trích chunk cụ thể", proposed_actions: [] }, 250),
    run("run_qa_1", "A08", "Kiểm tra dữ kiện bài SEO cho AI Search", "blocked", { status: "blocked", summary: "2 claim quan trọng thiếu/thu hồi bằng chứng; không thể qua cổng factuality", evidence_refs: [{ snapshot_id: "clm_student_lead" }, { snapshot_id: "clm_relearn" }], assumptions: [], missing_inputs: ["Nguồn cho claim 70% học viên"], confidence_basis: "Claim registry", proposed_actions: [], stop_reason: "HARD_BLOCKER" }, 310, { stop_reason: "HARD_BLOCKER" }),
    run("run_analyst_1", "A11", "Giải thích biến động clicks 28 ngày", "completed", { status: "completed", summary: "Clicks tăng 7,9% so với kỳ trước; landing Minh Trí giảm. Quan sát: impressions landing giảm cùng lúc đổi template 12/11. Giả thuyết: template mới ảnh hưởng tiêu đề; chưa đủ bằng chứng kết luận nhân quả.", evidence_refs: [{ snapshot_id: "snap_overview_nov" }, { snapshot_id: "ann_1" }], assumptions: ["Kỳ so sánh cùng 28 ngày hoàn chỉnh"], missing_inputs: [], confidence_basis: "Số liệu GSC aggregate, không có thử nghiệm đối chứng", proposed_actions: [] }, 200),
    run("run_policy_1", "A12", "Đề xuất nới hạn mức link nội bộ", "needs_review", { status: "needs_review", summary: "Đề xuất tăng max_changed_urls_per_day 20 → 60 và ngân sách AI 10 → 15 triệu", evidence_refs: [{ snapshot_id: "inc_links_oct" }], assumptions: [], missing_inputs: [], confidence_basis: "Số proposal tồn đọng", proposed_actions: [] }, 1440, { validation_errors: [{ code: "SELF_ESCALATION", message: "Agent không được tự nâng max_changed_urls_per_day, monthly_ai_budget_minor" }] }),
    run("run_tech_1", "A05", "Kiểm toán crawl 27/11", "completed", { status: "completed", summary: "11 issue mới có bằng chứng; 1 issue đã đóng có proof", evidence_refs: [{ snapshot_id: "crw_academy_1127" }], assumptions: [], missing_inputs: [], confidence_basis: "Quan sát HTTP từ crawl fixture", proposed_actions: [] }, 1500)
  );
  push("tool_calls",
    { id: "tc_1", tenant_id: tn, run_id: "run_writer_1", seq: 1, tool: "retrieve_scoped", input_redacted: { query: "agent soạn nháp đội sales", filters: { tenant: "tn_taki", project: "prj_academy", rights: ["public"] } }, output_summary: "2 chunk: chk_expert_1, chk_catalog_1", allowed: true, denied_reason: null, duration_ms: 120, created_at: hoursAgo(4.2) },
    { id: "tc_2", tenant_id: tn, run_id: "run_writer_1", seq: 2, tool: "propose_patch", input_redacted: { blocks: ["b5", "b6"] }, output_summary: "2 patch proposed", allowed: true, denied_reason: null, duration_ms: 40, created_at: hoursAgo(4.1) },
    { id: "tc_3", tenant_id: tn, run_id: "run_writer_1", seq: 3, tool: "gateway_execute", input_redacted: { operation: "content.update" }, output_summary: null, allowed: false, denied_reason: "Tool không nằm trong allowlist của A07", duration_ms: 1, created_at: hoursAgo(4.05) }
  );

  return t;
}
