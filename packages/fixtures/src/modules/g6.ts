/**
 * Fixtures bổ sung của nhóm màn G6 (xem docs/DEV_GUIDE.md). Chỉ nhóm G6 sửa file này.
 * Trả về các dòng cần chèn thêm theo bảng; extraOrder liệt kê bảng mới do migration 056_g6.sql tạo.
 *
 * Nội dung: mô hình attribution thứ hai (tuyến tính, tách organic assisted), lần chạy attribution có version,
 * ba thí nghiệm (đang chạy chưa đủ ngày, đã kết luận có đối chứng, chỉ quan sát trước/sau) + đơn vị + chuỗi ngày,
 * sổ bài học (candidate do A12 đề xuất, reviewed, active đã duyệt, revoked), agent run bổ sung, job/dead letter
 * (có một job của tenant Beta để kiểm thử cách ly), sự cố mở, định nghĩa và lần chạy báo cáo.
 * Số trong báo cáo được tính lại từ fixtures lõi (không gõ tay).
 */
import { evaluateExperiment, attributedRevenue, validateCredits, type Credit, type OrderSnapshot } from "@taki/domain";
import { ATTRIBUTION_MODEL, DOMAIN, P, PERIOD, S, T, U, coreTables } from "../core";
import { DEMO_ANCHOR, at, days, daysAgo, hoursAgo, pad, rng, sha, type Row } from "../util";

export const extraOrder: string[] = ["attribution_runs", "experiment_daily"];

export const LINEAR_MODEL = "demo_linear_v1";

const url = (path: string) => `https://${DOMAIN.academy}${path}`;

/** Hash danh sách người nhận (chữ thường, sắp xếp); API dùng đúng công thức này. */
export function recipientsHash(list: string[]): string {
  return sha([...new Set(list.map((x) => x.trim().toLowerCase()))].sort());
}

function attributionSnapshot(orders: Row[], credits: Row[], model: string, start: string, end: string) {
  const inPeriod = orders.filter((o) => o.is_current && String(o.order_date) >= start && String(o.order_date) <= end);
  const snaps: OrderSnapshot[] = inPeriod.map((o) => ({ order_id: String(o.external_id), currency: String(o.currency), gross_minor: BigInt(Number(o.gross_minor)), discount_minor: BigInt(Number(o.discount_minor)), refunded_minor: BigInt(Number(o.refunded_minor)), status: o.status as OrderSnapshot["status"] }));
  const cr: Credit[] = credits.filter((c) => c.model_version === model).map((c) => ({ order_id: String(c.order_external_id), model_version: String(c.model_version), touch_id: String(c.touch_id), channel: String(c.channel), credit: Number(c.credit) }));
  const v = validateCredits(cr);
  const bad = new Set(v.conflicts.map((c) => c.order_id));
  const clean = cr.filter((c) => !bad.has(c.order_id));
  const by = attributedRevenue(snaps, clean, "organic_search", model);
  const ids = new Set(snaps.map((s) => s.order_id));
  return {
    model_version: model,
    period: { start, end },
    orders_in_period: snaps.length,
    orders_with_credit: new Set(cr.filter((c) => ids.has(c.order_id)).map((c) => c.order_id)).size,
    excluded_conflicts: v.conflicts.map((c) => ({ order_id: c.order_id, total: c.total })),
    attributed_by_currency: Object.fromEntries(Object.entries(by).map(([k, x]) => [k, x.toString()])),
    changed: false
  };
}

export function tables(): Record<string, Row[]> {
  const t: Record<string, Row[]> = {};
  const push = (name: string, ...rows: Row[]) => { (t[name] ??= []).push(...rows); };
  const tn = T.taki;
  const core = coreTables();
  const r = rng(6060606);

  // ---------- Attribution: mô hình tuyến tính (organic assisted tách khỏi last non-direct) ----------
  const orders = core.crm_orders ?? [];
  const baseCredits = (core.attribution_credits ?? []).filter((c) => c.model_version === ATTRIBUTION_MODEL);
  const linear: Row[] = [];
  const credit = (ord: string, channel: string, c: number, landing: string | null) => ({ id: `cr_lin_${ord}_${channel}`, tenant_id: tn, project_id: P.academy, order_external_id: ord, model_version: LINEAR_MODEL, touch_id: `touch_lin_${ord}_${channel}`, channel, landing_page: landing, credit: c, created_at: hoursAgo(4) });
  let assisted = 0;
  const currentOrders = orders.filter((o) => o.is_current).sort((a, b) => String(a.external_id).localeCompare(String(b.external_id)));
  for (const o of currentOrders) {
    const ext = String(o.external_id);
    const cs = baseCredits.filter((c) => c.order_external_id === ext);
    const organic = cs.find((c) => c.channel === "organic_search");
    const paid = cs.find((c) => c.channel !== "organic_search");
    if (organic && !paid) linear.push(credit(ext, "organic_search", 1, (organic.landing_page as string | null) ?? null));
    else if (organic && paid) linear.push(credit(ext, "organic_search", 0.5, null), credit(ext, "paid_social", 0.5, null));
    else if (paid && assisted < 8) {
      assisted++;
      linear.push(credit(ext, "organic_search", 0.4, url("/blog/lua-chon-ai-agent-phu-hop/")), credit(ext, "paid_social", 0.6, null));
    } else if (paid) linear.push(credit(ext, "paid_social", 1, null));
  }
  push("attribution_credits", ...linear);

  const allCredits = [...baseCredits, ...linear];
  push("attribution_runs",
    { id: "atr_base_1128", tenant_id: tn, project_id: P.academy, model_version: ATTRIBUTION_MODEL, period_start: PERIOD.start, period_end: PERIOD.end, status: "completed", result: attributionSnapshot(orders, allCredits, ATTRIBUTION_MODEL, PERIOD.start, PERIOD.end), job_id: null, created_by: U.linh, created_at: hoursAgo(4), finished_at: hoursAgo(4) },
    { id: "atr_linear_1128", tenant_id: tn, project_id: P.academy, model_version: LINEAR_MODEL, period_start: PERIOD.start, period_end: PERIOD.end, status: "completed", result: attributionSnapshot(orders, allCredits, LINEAR_MODEL, PERIOD.start, PERIOD.end), job_id: null, created_by: U.linh, created_at: hoursAgo(4), finished_at: hoursAgo(4) }
  );

  // ---------- Thí nghiệm ----------
  const exp = (id: string, extra: Row) => ({
    id, tenant_id: tn, project_id: P.academy, site_id: S.academy, guardrail_metrics: [], exclusions: null, baseline_snapshot_ids: ["snap_overview_nov"], stopping_criteria: null, min_units: 5, cooldown_days: 14, confounders: [], started_on: null, ended_on: null, result: null, created_by: U.linh, created_at: daysAgo(30), updated_at: daysAgo(1), version: 1, ...extra
  });
  const unitRows = (expId: string, arm: "treatment" | "comparison", n: number, slugPrefix: string, base: number, cur: number, spread: number) =>
    Array.from({ length: n }, (_, i) => {
      const jitter = 1 + (r() - 0.5) * spread;
      return { id: `eu_${expId}_${arm}_${pad(i + 1, 2)}`, tenant_id: tn, experiment_id: expId, arm, url: url(`/blog/${slugPrefix}-${pad(i + 1, 2)}/`), baseline_value: Math.round(base * jitter * 100000) / 100000, current_value: Math.round(cur * jitter * 100000) / 100000 };
    });

  // 1) Đang chạy, ngày 9/28: chưa đủ dữ liệu
  push("experiments", exp("exp_title_benefit", {
    name: "EXP-036 · Tiêu đề nêu rõ lợi ích (bài blog hướng dẫn)",
    hypothesis: "Tiêu đề nêu rõ lợi ích cụ thể sẽ tăng CTR tự nhiên của nhóm bài blog hướng dẫn so với nhóm so sánh cùng template.",
    primary_metric: "gsc_ctr",
    guardrail_metrics: ["gsc_impressions", "qualified_leads"],
    unit_type: "page",
    assignment: "Ghép cặp 40 bài blog cùng template theo impressions 28 ngày, chia luân phiên 20 thay đổi / 20 so sánh (không ngẫu nhiên theo người dùng).",
    exclusions: "Loại landing khoá học (đổi template 12/11) và bài có chiến dịch quảng cáo riêng.",
    analysis_plan: "Difference-in-differences CTR trung bình mỗi URL giữa nhóm thay đổi và nhóm so sánh sau đủ 28 ngày quan sát; không kết luận khi chưa đủ cửa sổ.",
    stopping_criteria: "Dừng nếu impressions nhóm thay đổi thấp hơn nhóm so sánh trên 20% trong 7 ngày liên tiếp (guardrail).",
    min_units: 10,
    observation_days: 28,
    cooldown_days: 14,
    confounders: ["Mùa vụ: nhu cầu tìm kiếm tăng cuối tháng, ảnh hưởng đồng thời cả hai nhóm"],
    status: "running",
    started_on: "2026-11-20",
    created_at: daysAgo(12)
  }));
  push("experiment_units", ...unitRows("exp_title_benefit", "treatment", 20, "huong-dan-a", 0.0294, 0.0311, 0.2), ...unitRows("exp_title_benefit", "comparison", 20, "huong-dan-b", 0.0291, 0.0294, 0.2));
  const dates = days(PERIOD.start, 28);
  dates.forEach((d, i) => {
    const season = 1 + i * 0.022;
    const compClicks = Math.round(31 * season * (1 + (r() - 0.5) * 0.06) * 10) / 10;
    const compImpr = Math.round(1040 * season * (1 + (r() - 0.5) * 0.04));
    const after = d >= "2026-11-20";
    const trtClicks = Math.round(compClicks * (after ? 1.071 : 1.01) * 10) / 10;
    const trtImpr = Math.round(compImpr * (after ? 1.013 : 1.0));
    push("experiment_daily",
      { id: `ed_tb_${d}_t_c`, tenant_id: tn, experiment_id: "exp_title_benefit", date: d, arm: "treatment", metric: "clicks", value: trtClicks },
      { id: `ed_tb_${d}_t_i`, tenant_id: tn, experiment_id: "exp_title_benefit", date: d, arm: "treatment", metric: "impressions", value: trtImpr },
      { id: `ed_tb_${d}_c_c`, tenant_id: tn, experiment_id: "exp_title_benefit", date: d, arm: "comparison", metric: "clicks", value: compClicks },
      { id: `ed_tb_${d}_c_i`, tenant_id: tn, experiment_id: "exp_title_benefit", date: d, arm: "comparison", metric: "impressions", value: compImpr }
    );
  });

  // 2) Đã kết luận, có nhóm đối chứng
  const mdT = unitRows("exp_meta_desc", "treatment", 12, "meta-a", 0.028, 0.0322, 0.15);
  const mdC = unitRows("exp_meta_desc", "comparison", 12, "meta-b", 0.0285, 0.0291, 0.15);
  const avg = (rows: Row[], k: string) => rows.reduce((a, x) => a + Number(x[k]), 0) / rows.length;
  const mdResult = evaluateExperiment({ observation_days_required: 42, observed_days: 42, min_units: 8, treatment: { units: 12, baseline: avg(mdT, "baseline_value"), current: avg(mdT, "current_value") }, comparison: { units: 12, baseline: avg(mdC, "baseline_value"), current: avg(mdC, "current_value") }, confounders: [] });
  push("experiments", exp("exp_meta_desc", {
    name: "EXP-031 · Viết lại meta description theo ý định tìm kiếm",
    hypothesis: "Meta description trả lời trực tiếp ý định tìm kiếm sẽ tăng CTR của bài so sánh công cụ so với nhóm giữ nguyên.",
    primary_metric: "gsc_ctr",
    guardrail_metrics: ["gsc_impressions"],
    unit_type: "page",
    assignment: "24 bài so sánh công cụ ghép cặp theo vị trí trung bình, 12 thay đổi / 12 giữ nguyên.",
    analysis_plan: "Difference-in-differences CTR trung bình mỗi URL, cửa sổ 42 ngày do bài cần thời gian được crawl lại.",
    stopping_criteria: "Dừng nếu CTR nhóm thay đổi giảm trên 15% so với baseline trong 14 ngày.",
    min_units: 8,
    observation_days: 42,
    status: "concluded",
    started_on: "2026-09-14",
    ended_on: "2026-10-25",
    result: { ...mdResult, observed_days: 42, evaluated_at: daysAgo(12), treatment: { units: 12 }, comparison: { units: 12 } },
    created_at: daysAgo(80),
    updated_at: daysAgo(12),
    version: 3
  }));
  push("experiment_units", ...mdT, ...mdC);

  // 3) Chỉ quan sát trước/sau (không có nhóm đối chứng)
  push("experiments", exp("exp_faq_prepost", {
    name: "EXP-037 · Bổ sung FAQ cuối bài (quan sát trước/sau)",
    hypothesis: "Bổ sung mục FAQ trả lời câu hỏi phụ cuối bài sẽ tăng clicks của nhóm bài kiến thức.",
    primary_metric: "gsc_clicks",
    unit_type: "url_group",
    assignment: "Một nhóm 8 bài kiến thức được thêm FAQ cùng ngày; không có nhóm so sánh tương đồng.",
    analysis_plan: "So sánh clicks trung bình mỗi URL 35 ngày trước và sau thay đổi; chỉ là quan sát, không suy nhân quả.",
    min_units: 5,
    observation_days: 35,
    confounders: ["Cập nhật thuật toán ngày 05/11 (ghi nhận từ thông báo công khai)", "Đổi template trang khoá học ngày 12/11"],
    status: "evaluating",
    started_on: "2026-10-20",
    created_at: daysAgo(45)
  }));
  push("experiment_units", ...unitRows("exp_faq_prepost", "treatment", 8, "kien-thuc", 40, 42.1, 0.3));

  // ---------- Sổ bài học ----------
  const lesson = (id: string, extra: Row) => ({ id, tenant_id: tn, project_id: P.academy, site_id: S.academy, scope: { site_ids: [S.academy], locale: "vi-VN", industry: "Đào tạo kinh doanh SME" }, evidence: [], source_id: null, reviewed_by: null, approved_by: null, expires_at: null, created_at: daysAgo(3), updated_at: daysAgo(3), version: 1, reviewed_at: null, approved_at: null, decision_note: null, ...extra });
  push("lessons",
    lesson("les_title_benefit", { title: "LH-104 · Tiêu đề nêu lợi ích cụ thể cho bài hướng dẫn", statement: "Tiêu đề nêu lợi ích cụ thể có thể tăng CTR bài hướng dẫn; mới quan sát 9/28 ngày nên chưa đủ dữ liệu.", evidence: [{ type: "experiment", id: "exp_title_benefit", note: "CTR +0,17 điểm % (ngày 9/28)" }], source_type: "experiment", source_id: "exp_title_benefit", confidence: "low", applicability: "Chỉ bài blog hướng dẫn tiếng Việt của demo.taki.vn; chưa áp cho landing khoá học.", state: "candidate", proposed_by: U.agent, proposed_by_type: "agent", scope: { site_ids: [S.academy], locale: "vi-VN", industry: "Đào tạo kinh doanh SME", page_types: ["blog_huong_dan"] }, created_at: hoursAgo(20), updated_at: hoursAgo(20) }),
    lesson("les_faq_end", { title: "LH-105 · Bổ sung FAQ cuối bài kiến thức", statement: "Nhóm bài có FAQ tăng clicks sau thay đổi; chỉ là quan sát trước/sau, có biến nhiễu cập nhật thuật toán.", evidence: [{ type: "experiment", id: "exp_faq_prepost", note: "Clicks +5,2% (trước/sau, không có đối chứng)" }], source_type: "experiment", source_id: "exp_faq_prepost", confidence: "low", applicability: "Chỉ nhóm bài kiến thức của demo.taki.vn.", state: "candidate", proposed_by: U.agent, proposed_by_type: "agent", created_at: hoursAgo(18), updated_at: hoursAgo(18) }),
    lesson("les_meta_desc", { title: "LH-097 · Meta description trả lời trực tiếp ý định tìm kiếm", statement: "Với bài so sánh công cụ, meta description trả lời trực tiếp ý định tăng CTR so với nhóm giữ nguyên (difference-in-differences, 42 ngày).", evidence: [{ type: "experiment", id: "exp_meta_desc", note: "CTR nhóm thay đổi tăng hơn nhóm so sánh" }], source_type: "experiment", source_id: "exp_meta_desc", confidence: "medium", applicability: "Bài so sánh công cụ tiếng Việt của demo.taki.vn; site khác cần thử nghiệm riêng.", state: "active", proposed_by: U.agent, proposed_by_type: "agent", reviewed_by: U.lan, reviewed_at: daysAgo(12), approved_by: U.bao, approved_at: "2026-11-18T03:00:00.000Z", expires_at: "2027-03-31", decision_note: "Duyệt cho đúng phạm vi bài so sánh của Academy", created_at: daysAgo(13), updated_at: daysAgo(11), version: 4 }),
    lesson("les_link_batch_cap", { title: "LH-090 · Giới hạn batch link nội bộ 20 URL/ngày", statement: "Sau sự cố chèn sai anchor tháng 10, batch link nội bộ nên giới hạn 20 URL/ngày và kiểm tra sau render.", evidence: [{ type: "incident", id: "inc_links_oct", note: "14 bài bị chèn sai anchor" }], source_type: "incident", source_id: "inc_links_oct", confidence: "medium", applicability: "Thao tác links.patch trên demo.taki.vn.", state: "reviewed", proposed_by: U.agent, proposed_by_type: "agent", reviewed_by: U.lan, reviewed_at: daysAgo(2), created_at: daysAgo(6), updated_at: daysAgo(2), version: 2 }),
    lesson("les_cta_position", { title: "LH-106 · CTA tư vấn đặt sau phần so sánh", statement: "Chuyên gia đề xuất đặt CTA tư vấn ngay sau bảng so sánh thay vì cuối bài.", evidence: [{ type: "expert", id: "doc_expert_qa", note: "Phỏng vấn chuyên gia bán hàng" }], source_type: "expert", source_id: null, confidence: "low", applicability: "Bài so sánh có CTA tư vấn của demo.taki.vn.", state: "candidate", proposed_by: U.lan, proposed_by_type: "user", created_at: daysAgo(1), updated_at: daysAgo(1) }),
    lesson("les_kw_density", { title: "LH-081 · Lặp từ khoá chính trong mọi H2", statement: "Đề xuất lặp từ khoá chính trong mọi H2 để tăng thứ hạng.", evidence: [], source_type: "qa_outcome", source_id: null, confidence: "low", applicability: "Không áp dụng.", state: "revoked", proposed_by: U.agent, proposed_by_type: "agent", reviewed_by: U.lan, reviewed_at: daysAgo(20), decision_note: "Thu hồi: không có bằng chứng đối chứng, trái hướng dẫn nội dung hữu ích.", created_at: daysAgo(25), updated_at: daysAgo(20), version: 2 })
  );

  // ---------- Agent run bổ sung ----------
  const runRow = (id: string, code: string, mission: string, status: string, minutesAgo: number, extra: Row = {}) => ({
    id, tenant_id: tn, project_id: P.academy, site_id: S.academy, agent_code: code, mission, input_snapshot_ids: ["snap_overview_nov"], input_hash: sha(`${id}-input`), tool_allowlist: [], status, output: null, validation_errors: [], provider: "demo", model: "demo-deterministic", prompt_version: `${code.toLowerCase()}-prompt-v2`, cost_estimated_minor: 90_000, cost_actual_minor: null, currency: "VND", tokens_in: null, tokens_out: null, parent_run_id: null, created_by: U.lan, stop_reason: null, created_at: at(DEMO_ANCHOR, -minutesAgo), started_at: at(DEMO_ANCHOR, -minutesAgo), finished_at: null, ...extra
  });
  push("agent_runs",
    runRow("run_research_live", "A03", "Quan sát SERP 40 truy vấn ưu tiên tuần 49", "running", 12, { tool_allowlist: ["keyword_provider", "serp_provider", "read_gsc"], tokens_in: 1800, parent_run_id: "run_orch_1" }),
    runRow("run_strategy_1", "A04", "Cập nhật roadmap cụm AI Agent theo cơ hội mới", "completed", 900, { tool_allowlist: ["read_state", "create_opportunity"], output: { status: "completed", summary: "Đề xuất tách cụm AI Agent thành hướng dẫn và so sánh; gộp URL chỉ là đề xuất.", evidence_refs: [{ snapshot_id: "opp_split_cluster" }], assumptions: ["Writer còn 40 giờ trong tháng"], missing_inputs: [], confidence_basis: "Dựa trên cơ hội có điểm ưu tiên và dữ liệu GSC aggregate; không phải xác suất lên TOP", proposed_actions: [] }, cost_actual_minor: 61_000, tokens_in: 3900, tokens_out: 700, finished_at: at(DEMO_ANCHOR, -896), parent_run_id: "run_orch_1" }),
    runRow("run_link_failed", "A09", "Đề xuất link nội bộ cho trang mồ côi", "failed", 700, { tool_allowlist: ["read_graph", "propose_links", "propose_schema"], output: { status: "completed", summary: "Đề xuất 3 link", evidence_refs: [{ snapshot_id: "snap_khong_ton_tai" }] }, validation_errors: [{ path: "evidence_refs.0.snapshot_id", message: "Evidence snap_khong_ton_tai không tồn tại trong phạm vi tenant" }, { path: "assumptions", message: "Thiếu trường bắt buộc" }], cost_actual_minor: 22_000, tokens_in: 2100, tokens_out: 400, stop_reason: "OUTPUT_INVALID", finished_at: at(DEMO_ANCHOR, -697) }),
    runRow("run_brief_cancelled", "A06", "Brief bài đo hiệu quả AI Agent", "cancelled", 400, { tool_allowlist: ["retrieve_scoped", "create_brief_draft"], stop_reason: "Người dùng huỷ trước khi chạy: chờ xác nhận bảng giá", finished_at: at(DEMO_ANCHOR, -395), created_by: U.thu })
  );
  push("tool_calls",
    { id: "tc_g6_1", tenant_id: tn, run_id: "run_link_failed", seq: 1, tool: "read_graph", input_redacted: { url: url("/blog/bang-kiem-tu-dong-hoa/") }, output_summary: "Đồ thị 21 URL", allowed: true, denied_reason: null, duration_ms: 80, created_at: at(DEMO_ANCHOR, -699) },
    { id: "tc_g6_2", tenant_id: tn, run_id: "run_link_failed", seq: 2, tool: "links.patch", input_redacted: { operation: "links.patch", target: "[REDACTED]" }, output_summary: null, allowed: false, denied_reason: "Ghi trực tiếp không nằm trong allowlist: A09 chỉ được đề xuất, ghi qua action gateway", duration_ms: 1, created_at: at(DEMO_ANCHOR, -698) },
    { id: "tc_g6_3", tenant_id: tn, run_id: "run_research_live", seq: 1, tool: "serp_provider", input_redacted: { queries: 40, locale: "vi-VN", geo: "VN" }, output_summary: "Đang thu 18/40 truy vấn", allowed: true, denied_reason: null, duration_ms: null, created_at: at(DEMO_ANCHOR, -11) }
  );

  // ---------- Job, dead letter (tenant Beta có dòng riêng để kiểm thử cách ly) ----------
  const job = (id: string, tenant: string, project: string, queue: string, kind: string, state: string, minutesAgo: number, extra: Row = {}) => ({
    id, tenant_id: tenant, project_id: project, queue, kind, payload: {}, dedupe_key: `g6:${id}`, state, priority: 5, attempts: 1, max_attempts: 5, run_after: at(DEMO_ANCHOR, -minutesAgo), deadline: null, lease_owner: null, lease_until: null, fence_token: 1, retry_class: null, last_error: null, result: null, correlation_id: `corr_${id}`, created_by: U.lan, created_at: at(DEMO_ANCHOR, -minutesAgo), updated_at: at(DEMO_ANCHOR, -minutesAgo + 2), ...extra
  });
  push("jobs",
    job("job_g6_sync_gsc", tn, P.academy, "sync", "sync.run", "done", 180, { payload: { sync_job_id: "syn_gsc_academy_1128" }, result: { revision: 2 } }),
    job("job_g6_sync_ga4", tn, P.academy, "sync", "sync.run", "done", 178, { payload: { sync_job_id: "syn_ga4_academy_1128" }, result: { unchanged: true } }),
    job("job_g6_crawl", tn, P.academy, "crawl", "crawl.run", "done", 1580, { payload: { crawl_run_id: "crw_academy_1127" }, result: { urls_fetched: 21 } }),
    job("job_g6_agent_orch", tn, P.academy, "agent", "agent.run", "done", 600, { payload: { run_id: "run_orch_1" }, result: { ok: true } }),
    job("job_g6_agent_link", tn, P.academy, "agent", "agent.run", "done", 700, { payload: { run_id: "run_link_failed" }, result: { ok: false } }),
    job("job_g6_agent_cancel", tn, P.academy, "agent", "agent.run", "cancelled", 400, { payload: { run_id: "run_brief_cancelled" }, attempts: 0, last_error: "Huỷ theo yêu cầu người dùng" }),
    job("job_g6_sync_drift", tn, P.academy, "sync", "sync.run", "failed", 1560, { payload: { sync_job_id: "syn_ga4_academy_drift" }, last_error: "Schema drift: metric 'conversions' không còn; access_token=ya29.DEMOSECRETVALUE123 bị bỏ qua", retry_class: "schema_drift", max_attempts: 1 }),
    job("job_g6_sync_dead", tn, P.academy, "sync", "sync.run", "dead", 300, { payload: { sync_job_id: "syn_g6_gsc_1127" }, attempts: 5, last_error: "exception: kết nối DB bị đặt lại khi ghi partition", retry_class: "exception" }),
    job("job_g6_publish_dead", tn, P.academy, "publish", "publish.execute", "dead", 195, { payload: { command_id: "cmd_publish_timeout" }, attempts: 1, max_attempts: 1, last_error: "Timeout 30 giây sau khi gửi; lệnh chuyển unknown, chờ đối soát", retry_class: "remote_unknown" }),
    job("job_g6_report_running", tn, P.academy, "report", "report.render", "running", 3, { payload: { report_run_id: "rpt_run_w48" }, lease_owner: "worker-report-1", lease_until: at(DEMO_ANCHOR, 600), fence_token: 2 }),
    job("job_g6_beta_sync", T.beta, P.beta, "sync", "sync.run", "dead", 90, { payload: { sync_job_id: "syn_beta_secret" }, attempts: 5, last_error: "Beta: lỗi nội bộ tenant khác", created_by: U.thanh })
  );
  push("sync_jobs", { id: "syn_g6_gsc_1127", tenant_id: tn, connection_id: "con_gsc_academy", source: "gsc", partition_key: "property/2026-11-27", window_start: "2026-11-27", window_end: "2026-11-27", state: "failed", watermark: "2026-11-26", checkpoint: { page_token: null }, row_count: 0, checksum: null, data_through: null, error: "exception: kết nối DB bị đặt lại khi ghi partition", retry_after: null, job_id: "job_g6_sync_dead", started_at: hoursAgo(5), finished_at: hoursAgo(4.9), created_at: hoursAgo(5) });
  push("dead_letters",
    { id: "dl_g6_sync_1127", tenant_id: tn, source: "sync:sync.run", error_class: "exception", redacted_payload: { job_id: "job_g6_sync_dead", sync_job_id: "syn_g6_gsc_1127", error: "kết nối DB bị đặt lại khi ghi partition" }, created_at: hoursAgo(4.9), replayed_at: null, replayed_by: null, replay_job_id: null, replay_reason: null },
    { id: "dl_g6_publish_unknown", tenant_id: tn, source: "publish:publish.execute", error_class: "remote_unknown", redacted_payload: { job_id: "job_g6_publish_dead", command_id: "cmd_publish_timeout", error: "Timeout sau khi gửi; CMS có thể đã nhận bài" }, created_at: hoursAgo(3.2), replayed_at: null, replayed_by: null, replay_job_id: null, replay_reason: null },
    { id: "dl_g6_beta", tenant_id: T.beta, source: "sync:sync.run", error_class: "exception", redacted_payload: { job_id: "job_g6_beta_sync", note: "Dữ liệu riêng tenant Beta" }, created_at: hoursAgo(1.5), replayed_at: null, replayed_by: null, replay_job_id: null, replay_reason: null }
  );

  // ---------- Cảnh báo bổ sung (đã xác nhận / đã xử lý) và sự cố đang mở ----------
  const alert = (id: string, kind: string, severity: string, title: string, detail: string, source: string, link: string, status: string, firstH: number, extra: Row = {}) =>
    ({ id, tenant_id: tn, project_id: P.academy, site_id: S.academy, kind, severity, title, detail, source, dedupe_key: `${kind}:g6:${id}`, status, owner_user_id: null, evidence: {}, link, first_seen: hoursAgo(firstH), last_seen: hoursAgo(Math.max(0.5, firstH - 1)), resolved_at: null, acknowledged_by: null, acknowledged_at: null, snoozed_until: null, status_reason: null, ...extra });
  push("alerts",
    alert("alr_g6_crawl_stopped", "crawl_stopped", "medium", "Crawl 20/11 bị dừng giữa chừng", "Lần crawl 20/11 bị huỷ sau 12/40 URL; observation đã thu được giữ lại.", "crawler", "/technical/crawls", "resolved", 200, { resolved_at: daysAgo(7), status_reason: "Đã chạy lại crawl 27/11 đầy đủ", owner_user_id: U.minh }),
    alert("alr_g6_report_late", "report_delayed", "low", "Báo cáo tuần đang dựng lâu hơn thường lệ", "Job dựng báo cáo tuần 48 đang chạy, chưa có lỗi.", "report", "/assistant", "acknowledged", 1, { acknowledged_by: U.lan, acknowledged_at: hoursAgo(0.5), status_reason: "Đã biết, chờ worker báo cáo hoàn tất", owner_user_id: U.lan })
  );
  push("incidents", { id: "inc_publish_unknown", tenant_id: tn, project_id: P.academy, severity: "sev2", title: "Lệnh đăng bài timeout, chưa rõ kết quả trên CMS", status: "open", owner_user_id: U.minh, affected_scope: { site_id: S.academy, commands: ["cmd_publish_timeout"], changesets: ["cs_publish_timeout"], urls: 1 }, timeline: [{ at: hoursAgo(3.2), note: "CMS timeout sau khi gửi bài", actor: "Publisher gateway" }, { at: hoursAgo(3.1), note: "Lệnh chuyển unknown; chặn gửi lại mù, xếp job đối soát", actor: "Hệ thống" }, { at: hoursAgo(2.8), note: "Giao Lê Hoàng Minh đối soát marker trên CMS", actor: "Phạm Ngọc Lan" }], opened_at: hoursAgo(3.2), resolved_at: null });

  // ---------- Báo cáo: định nghĩa + lần chạy (số tính lại từ fixtures lõi) ----------
  const weekly = (start: string, end: string) => {
    const facts = (core.gsc_facts ?? []).filter((f) => f.site_id === S.academy && f.aggregation_type === "property" && f.property_type === "domain");
    const sum = (a: string, b: string, k: string) => facts.filter((f) => String(f.date) >= a && String(f.date) <= b).reduce((x, f) => x + Number(f[k]), 0);
    const leads = (core.crm_leads ?? []).filter((l) => l.source_channel === "organic_search" && String(l.created_date) >= start && String(l.created_date) <= end);
    const clicks = sum(start, end, "clicks");
    const impressions = sum(start, end, "impressions");
    return {
      clicks,
      impressions,
      ctr: impressions ? clicks / impressions : null,
      valid_leads: leads.filter((l) => l.status === "valid" || l.status === "qualified").length,
      qualified_leads: leads.filter((l) => l.status === "qualified").length
    };
  };
  const w48 = weekly("2026-11-22", "2026-11-28");
  const w47 = weekly("2026-11-15", "2026-11-21");
  const reportContent = (cur: ReturnType<typeof weekly>, prev: ReturnType<typeof weekly>, start: string, end: string, prevStart: string, prevEnd: string) => ({
    title: `Báo cáo SEO tuần ${start.slice(8, 10)}/${start.slice(5, 7)} đến ${end.slice(8, 10)}/${end.slice(5, 7)}/${end.slice(0, 4)}`,
    period: { start, end, previous: { start: prevStart, end: prevEnd } },
    metrics: [
      { key: "gsc_clicks", label: "Clicks GSC", value: cur.clicks, previous: prev.clicks, source: "GSC sc-domain:demo.taki.vn", data_through: end, snapshot_id: "snap_overview_nov" },
      { key: "gsc_impressions", label: "Impressions GSC", value: cur.impressions, previous: prev.impressions, source: "GSC sc-domain:demo.taki.vn", data_through: end, snapshot_id: "snap_overview_nov" },
      { key: "qualified_leads", label: "Lead đủ chuẩn (CRM, theo ngày tạo lead)", value: cur.qualified_leads, previous: prev.qualified_leads, source: "CRM nội bộ", data_through: end, snapshot_id: null }
    ],
    highlights: [
      { kind: "fact", text: "Landing Minh Trí Kinh Doanh giảm clicks so với kỳ trước", evidence: ["opp_refresh_minhtri"] },
      { kind: "fact", text: "Lệnh đăng bài tự động hoá bán hàng chưa rõ kết quả, đang đối soát", evidence: ["inc_publish_unknown"] },
      { kind: "hypothesis", text: "Giả thuyết: đổi template ngày 12/11 có thể ảnh hưởng tiêu đề landing; chưa đủ bằng chứng nhân quả", evidence: ["ann_1"] }
    ],
    notes: ["Số liệu tính bằng code từ snapshot nguồn; nguồn khác nhau không nối thành một funnel.", "Báo cáo không cam kết thứ hạng hay doanh thu."]
  });
  push("report_definitions",
    { id: "rpt_def_weekly_seo", tenant_id: tn, project_id: P.academy, name: "Báo cáo SEO tổng hợp tuần", metric_scope: { site_id: S.academy, metrics: ["gsc_clicks", "gsc_impressions", "gsc_ctr", "qualified_leads", "open_alerts"] }, recipients: ["bao@example.com", "lan@example.com"], recipients_approved_by: U.bao, schedule_cron: "0 8 * * 1", timezone: "Asia/Ho_Chi_Minh", status: "active", created_by: U.lan, created_at: daysAgo(40), version: 2, recipients_approved_hash: recipientsHash(["bao@example.com", "lan@example.com"]), recipients_approved_at: daysAgo(39), kind: "weekly_seo", updated_at: daysAgo(39) },
    { id: "rpt_def_leads", tenant_id: tn, project_id: P.academy, name: "Hiệu quả lead và CRM", metric_scope: { site_id: S.academy, metrics: ["qualified_leads", "confirmed_orders", "attributed_revenue"] }, recipients: ["bao@example.com", "linh@example.com"], recipients_approved_by: U.bao, schedule_cron: "0 8 * * 1", timezone: "Asia/Ho_Chi_Minh", status: "active", created_by: U.linh, created_at: daysAgo(35), version: 2, recipients_approved_hash: recipientsHash(["bao@example.com", "linh@example.com"]), recipients_approved_at: daysAgo(34), kind: "leads_crm", updated_at: daysAgo(34) },
    { id: "rpt_def_technical", tenant_id: tn, project_id: P.academy, name: "Tình trạng kỹ thuật hàng tháng", metric_scope: { site_id: S.academy, metrics: ["technical_issues", "open_alerts"] }, recipients: ["bao@example.com", "minh@example.com", "doitac@agency-demo.vn"], recipients_approved_by: null, schedule_cron: "0 8 1 * *", timezone: "Asia/Ho_Chi_Minh", status: "draft", created_by: U.minh, created_at: daysAgo(3), version: 1, recipients_approved_hash: null, recipients_approved_at: null, kind: "technical", updated_at: daysAgo(3) }
  );
  push("report_runs",
    { id: "rpt_run_w48", tenant_id: tn, project_id: P.academy, definition_id: "rpt_def_weekly_seo", kind: "weekly_seo", status: "ready", content: reportContent(w48, w47, "2026-11-22", "2026-11-28", "2026-11-15", "2026-11-21"), evidence: [{ type: "metric_snapshot", id: "snap_overview_nov", data_through: PERIOD.end }, { type: "incident", id: "inc_publish_unknown" }, { type: "opportunity", id: "opp_refresh_minhtri" }], storage_ref: null, created_by: U.lan, created_at: "2026-11-28T02:10:00.000Z", finished_at: "2026-11-28T02:10:40.000Z", job_id: null, period_start: "2026-11-22", period_end: "2026-11-28" },
    { id: "rpt_run_w47", tenant_id: tn, project_id: P.academy, definition_id: "rpt_def_weekly_seo", kind: "weekly_seo", status: "ready", content: reportContent(w47, weekly("2026-11-08", "2026-11-14"), "2026-11-15", "2026-11-21", "2026-11-08", "2026-11-14"), evidence: [{ type: "metric_snapshot", id: "snap_overview_nov", data_through: "2026-11-21" }], storage_ref: null, created_by: U.lan, created_at: "2026-11-21T02:10:00.000Z", finished_at: "2026-11-21T02:10:35.000Z", job_id: null, period_start: "2026-11-15", period_end: "2026-11-21" }
  );

  // ---------- Câu hỏi trợ lý mẫu ----------
  push("assistant_queries",
    { id: "aq_g6_clicks", tenant_id: tn, project_id: P.academy, user_id: U.bao, question: "Clicks 28 ngày qua là bao nhiêu?", answer: { text: "Clicks GSC 01/11 đến 28/11/2026: 48.000 (Domain property).", facts: [{ key: "gsc_clicks", label: "Clicks GSC", value: 48000, source: "GSC sc-domain:demo.taki.vn", data_through: PERIOD.end }], citations: [{ source: "GSC sc-domain:demo.taki.vn", snapshot_id: "snap_overview_nov", data_through: PERIOD.end }], hypotheses: [], intent: "gsc_clicks" }, status: "answered", created_at: hoursAgo(20) },
    { id: "aq_g6_competitor", tenant_id: tn, project_id: P.academy, user_id: U.bao, question: "Đối thủ X doanh thu bao nhiêu?", answer: { text: "Không có dữ liệu doanh thu của đối thủ trong hệ thống; không ước đoán.", facts: [], citations: [], hypotheses: [], abstain_reason: "Ngoài phạm vi dữ liệu đã kết nối", intent: "out_of_scope" }, status: "abstained", created_at: hoursAgo(19) }
  );

  return t;
}
