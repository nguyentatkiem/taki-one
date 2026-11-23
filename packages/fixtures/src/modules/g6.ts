/**
 * Fixtures nhóm G6 (hiệu suất và phát triển). Toàn bộ là dữ liệu minh hoạ, không phải đánh giá người thật.
 * - Thư viện KPI (metric_definitions) + scorecard kỳ 2026-11 cho 50 người (Kinh doanh 20, Marketing 16, Vận hành 14):
 *   43 scorecard đủ dữ liệu (final), 7 chưa chốt được (thiếu nguồn, mẫu nhỏ, nguồn cũ, đang phản biện) → tỷ lệ đủ dữ liệu 86%.
 *   NV001 = fixture vàng 110/90/100 trọng số 50/30/20 → 102; NV003 thiếu KPI chất lượng (coverage 0,7, final null, subtotal 75).
 * - Scorecard kỳ 2026-12 đang giao (nháp, chờ duyệt, đã duyệt, đang hiệu lực, một bản trọng số 90% bị chặn kích hoạt).
 * - OKR Q4/2026, chu kỳ đánh giá 2026 H2 (self/manager/peer; NV001 chỉ có 3 phản hồi đồng nghiệp), hiệu chỉnh, khiếu nại,
 *   kỹ năng, kế hoạch phát triển, PIP và ghi chú coaching riêng tư.
 */
import { D, dstr, proposalHash, scoreScorecard, type MetricSpec, type Observation } from "@taki/domain";
import { buildEmployees, LE, T, type Emp } from "../world";
import { int, pad, rng, vn, type Row } from "../util";

export const extraOrder: string[] = [
  "objectives", "key_results", "performance_evidence", "performance_checkins", "performance_comments", "target_change_requests",
  "review_rubrics", "review_cycles", "reviews", "review_assignments", "review_responses", "calibration_sessions", "calibration_decisions", "performance_appeals",
  "skills", "skill_requirements", "skill_assessments", "development_plans", "development_actions", "coaching_notes"
];

// ---------- hash dùng chung với API (apps/api/src/routes/modules/g6-common.ts) ----------
export function g6ScorecardHash(sc: { id: string; employment_id: string; period: string; effective_from: string }, metrics: { id: string; metric_definition_id: string; weight: string; target: string | null; normalization: string }[]): string {
  return proposalHash({
    id: sc.id,
    employment_id: sc.employment_id,
    period: sc.period,
    effective_from: sc.effective_from,
    metrics: [...metrics].sort((a, b) => a.id.localeCompare(b.id)).map((m) => [m.id, m.metric_definition_id, dstr(D(m.weight)), m.target === null ? null : dstr(D(m.target)), m.normalization])
  });
}
export function g6TargetChangeHash(t: { id: string; scorecard_metric_id: string; proposed_target: string; effective_from: string }): string {
  return proposalHash({ id: t.id, scorecard_metric_id: t.scorecard_metric_id, proposed_target: dstr(D(t.proposed_target)), effective_from: t.effective_from });
}
export function g6CalibrationHash(d: { id: string; review_id: string; from_rating: string | null; to_rating: string }, reviewVersion: number): string {
  return proposalHash({ id: d.id, review_id: d.review_id, from_rating: d.from_rating === null ? null : dstr(D(d.from_rating)), to_rating: dstr(D(d.to_rating)), review_version: reviewVersion });
}

const CREATED = vn("2026-09-20", "09:00");

type MD = { id: string; code: string; name: string; unit: string; direction: MetricSpec["direction"]; source: string; owner: string; cap: string | null; min_sample?: number | null; numerator?: string | null; denominator?: string | null; aggregation?: string; target_lo?: string; target_hi?: string; zero_actual_score?: string; zero_target_penalty_score?: string; quality_gate: string; measure_kind: string; formula: string; description: string; families: string[]; revision?: number; status?: string; supersedes_id?: string };

export const G6_METRICS: MD[] = [
  { id: "md_revenue", code: "KPI-REV", name: "Doanh thu đã thu", unit: "VND", direction: "higher_better", source: "CRM", owner: "Giám đốc kinh doanh", cap: "120", aggregation: "sum", numerator: "Tổng doanh thu đã thu tiền (đã trừ đơn hoàn trả tham chiếu giao dịch gốc)", quality_gate: "Chỉ tính giao dịch đã thu tiền; khử trùng theo mã giao dịch CRM và cửa sổ đo; giữ phiên bản owner (attribution)", measure_kind: "outcome", formula: "Điểm = thực tế / mục tiêu × 100, trần 120", description: "Doanh thu đã thu trong kỳ theo owner CRM; không lẫn doanh thu đặt hàng (booked).", families: ["Kinh doanh"] },
  { id: "md_quality", code: "KPI-QA", name: "Tỷ lệ cuộc tư vấn đạt chuẩn QA", unit: "ratio", direction: "higher_better", source: "QA (chấm mẫu)", owner: "Trưởng nhóm chất lượng", cap: "110", min_sample: 30, aggregation: "ratio_of_sums", numerator: "Số cuộc tư vấn đạt chuẩn", denominator: "Số cuộc được chấm (mẫu ngẫu nhiên)", quality_gate: "Mẫu chấm ngẫu nhiên, tối thiểu 30 cuộc; người chấm không phải quản lý trực tiếp", measure_kind: "quality", formula: "Tỷ lệ = đạt chuẩn / được chấm; điểm = tỷ lệ / mục tiêu × 100, trần 110", description: "Chất lượng tư vấn đo trên mẫu đủ lớn; mẫu nhỏ chỉ là tạm tính.", families: ["Kinh doanh"] },
  { id: "md_ontime", code: "KPI-OT", name: "Tỷ lệ đúng hạn (On-time)", unit: "ratio", direction: "higher_better", source: "CRM", owner: "Giám đốc kinh doanh", cap: "120", min_sample: 30, aggregation: "ratio_of_sums", numerator: "Số đơn/việc hoàn thành đúng hạn", denominator: "Tổng số đơn/việc đến hạn trong kỳ", quality_gate: "Chỉ tính việc có hạn trong kỳ; việc bị huỷ có lý do không tính vào mẫu số", measure_kind: "timeliness", formula: "Tỷ lệ đúng hạn = số đúng hạn / tổng số × 100%", description: "Mức hoàn thành đúng hạn các cam kết với khách hàng.", families: ["Kinh doanh"] },
  { id: "md_complaint", code: "KPI-CR", name: "Tỷ lệ khiếu nại (Complaint rate)", unit: "ratio", direction: "lower_better", source: "Helpdesk", owner: "Giám đốc vận hành", cap: "120", min_sample: 50, aggregation: "ratio_of_sums", numerator: "Số khiếu nại hợp lệ", denominator: "Số phiên hỗ trợ đã đóng", zero_actual_score: "120", zero_target_penalty_score: "0", quality_gate: "Khiếu nại được phân loại hợp lệ bởi người thứ hai; trùng phiên chỉ tính một lần", measure_kind: "quality", formula: "Thấp hơn tốt: điểm = mục tiêu / thực tế × 100; thực tế = 0 dùng chính sách điểm 0 (120), không chia 0", description: "Tỷ lệ khiếu nại hợp lệ trên số phiên hỗ trợ.", families: ["Vận hành"] },
  { id: "md_csat", code: "KPI-CSAT", name: "Điểm hài lòng CSAT (thang 5)", unit: "score_5", direction: "range", source: "Khảo sát sau hỗ trợ", owner: "Giám đốc vận hành", cap: "100", min_sample: 20, aggregation: "mean", target_lo: "4.5", target_hi: "5", quality_gate: "Chỉ phiếu khảo sát hợp lệ, mỗi phiên tối đa một phiếu", measure_kind: "quality", formula: "Trong dải [4,5; 5] → 100; dưới dải = thực tế / 4,5 × 100", description: "Điểm hài lòng trung bình theo dải mục tiêu.", families: ["Vận hành"] },
  { id: "md_sla", code: "KPI-SLA", name: "Phản hồi đúng SLA", unit: "ratio", direction: "higher_better", source: "Helpdesk", owner: "Giám đốc vận hành", cap: "110", min_sample: 50, aggregation: "ratio_of_sums", numerator: "Số phiên phản hồi trong SLA", denominator: "Tổng số phiên", quality_gate: "SLA tính theo giờ làm việc đã công bố", measure_kind: "timeliness", formula: "Điểm = tỷ lệ / mục tiêu × 100, trần 110", description: "Tốc độ phản hồi đúng cam kết dịch vụ.", families: ["Vận hành"] },
  { id: "md_mql", code: "KPI-MQL", name: "Lead đủ điều kiện bàn giao (MQL)", unit: "count", direction: "higher_better", source: "CRM", owner: "Trưởng khối Marketing", cap: "120", aggregation: "count_distinct", numerator: "Số lead đạt tiêu chí BANT, không trùng số điện thoại", quality_gate: "Lead trùng số điện thoại hoặc không qua tiêu chí bị loại trước khi đếm", measure_kind: "outcome", formula: "Điểm = thực tế / mục tiêu × 100, trần 120", description: "Lead đủ điều kiện được Kinh doanh chấp nhận.", families: ["Marketing"] },
  { id: "md_cpl", code: "KPI-CPL", name: "Chi phí trên lead đủ điều kiện", unit: "VND", direction: "lower_better", source: "Ads + CRM", owner: "Trưởng khối Marketing", cap: "120", min_sample: 30, aggregation: "ratio_of_sums", numerator: "Chi phí quảng cáo đã ghi nhận", denominator: "Số MQL", zero_actual_score: "100", zero_target_penalty_score: "0", quality_gate: "Chi phí lấy từ hoá đơn nền tảng đã đối chiếu", measure_kind: "cost", formula: "Thấp hơn tốt: điểm = mục tiêu / thực tế × 100, trần 120", description: "Hiệu quả chi phí tạo lead đủ điều kiện.", families: ["Marketing"] },
  { id: "md_campaign", code: "KPI-MS", name: "Mốc chiến dịch đúng kế hoạch (rubric)", unit: "rubric_100", direction: "milestone", source: "Bằng chứng dự án", owner: "Trưởng khối Marketing", cap: "100", aggregation: "rubric", quality_gate: "Rubric 0-100 có bằng chứng từng mốc, người chấm thứ hai xác nhận", measure_kind: "milestone", formula: "Điểm theo rubric mốc (0-100) có bằng chứng", description: "Mốc chiến dịch chấm theo rubric có bằng chứng.", families: ["Marketing"] },
  { id: "md_revenue_r2", code: "KPI-REV", name: "Doanh thu đã thu (bản sửa: trừ hoàn trả trong 30 ngày)", unit: "VND", direction: "higher_better", source: "CRM", owner: "Giám đốc kinh doanh", cap: "120", aggregation: "sum", numerator: "Doanh thu đã thu trừ hoàn trả phát sinh trong 30 ngày sau thu", quality_gate: "Như bản 1, thêm điều chỉnh hoàn trả 30 ngày", measure_kind: "outcome", formula: "Điểm = thực tế / mục tiêu × 100, trần 120", description: "Bản sửa đang chờ duyệt; scorecard đang dùng vẫn giữ bản 1.", families: ["Kinh doanh"], revision: 2, status: "draft", supersedes_id: "md_revenue" }
];

export interface G6Template { code: string; name: string; family: string; items: { metric_id: string; weight: string; target: string | null; note: string }[] }
export const G6_TEMPLATES: G6Template[] = [
  { code: "TPL-SALES", name: "Chuyên viên tư vấn (Kinh doanh)", family: "Kinh doanh", items: [
    { metric_id: "md_revenue", weight: "0.5", target: "100000000", note: "Doanh thu đã thu trong kỳ" },
    { metric_id: "md_quality", weight: "0.3", target: "0.95", note: "Tỷ lệ cuộc tư vấn đạt chuẩn ≥ 95%" },
    { metric_id: "md_ontime", weight: "0.2", target: "0.9", note: "Tỷ lệ hoàn thành đúng hạn ≥ 90%" }
  ] },
  { code: "TPL-MKT", name: "Chuyên viên Marketing", family: "Marketing", items: [
    { metric_id: "md_mql", weight: "0.4", target: "120", note: "MQL được Kinh doanh chấp nhận" },
    { metric_id: "md_cpl", weight: "0.3", target: "250000", note: "Chi phí trên MQL ≤ 250.000 đ" },
    { metric_id: "md_campaign", weight: "0.3", target: "100", note: "Rubric mốc chiến dịch" }
  ] },
  { code: "TPL-OPS", name: "Chăm sóc khách hàng (Vận hành)", family: "Vận hành", items: [
    { metric_id: "md_csat", weight: "0.4", target: null, note: "CSAT trong dải 4,5 đến 5" },
    { metric_id: "md_complaint", weight: "0.3", target: "0.02", note: "Tỷ lệ khiếu nại ≤ 2%" },
    { metric_id: "md_sla", weight: "0.3", target: "0.9", note: "Phản hồi đúng SLA ≥ 90%" }
  ] }
];

const specOf = (md: MD, target: string | null): MetricSpec => ({ id: md.id, direction: md.direction, target, range_lo: md.target_lo ?? null, range_hi: md.target_hi ?? null, cap: md.cap, min_sample: md.min_sample ?? null, zero_actual_score: md.zero_actual_score ?? null, zero_target_penalty_score: md.zero_target_penalty_score ?? null });

/** Kịch bản quan sát đặc biệt (theo mã NV): giá trị null = thiếu nguồn; status khác fresh = tạm tính. */
type ObsPlan = { value: string | null; numerator?: string | null; denominator?: string | null; sample?: number | null; status?: "fresh" | "stale" | "missing" | "disputed"; missing_reason?: string | null; disputed_reason?: string };

export function tables(): Record<string, Row[]> {
  const emps = buildEmployees();
  const by = new Map(emps.map((e) => [e.code, e]));
  const E = (code: string) => by.get(code)!;
  const r = rng(6062026);
  const out: Record<string, Row[]> = {};
  const add = (t: string, rows: Row[]) => (out[t] ??= []).push(...rows);
  const mdById = new Map(G6_METRICS.map((m) => [m.id, m]));

  // ---------- thư viện KPI ----------
  add("metric_definitions", G6_METRICS.map((m) => ({
    id: m.id, tenant_id: T, legal_entity_id: LE, code: m.code, name: m.name, unit: m.unit, direction: m.direction, numerator: m.numerator ?? null, denominator: m.denominator ?? null,
    aggregation: m.aggregation ?? "sum", source: m.source, window_desc: "Tháng dương lịch (ngày 01 đến cuối tháng)", frequency: "monthly", data_lag_days: 1, min_sample: m.min_sample ?? null, owner: m.owner,
    cap: m.cap, target_lo: m.target_lo ?? null, target_hi: m.target_hi ?? null, zero_actual_score: m.zero_actual_score ?? null, zero_target_penalty_score: m.zero_target_penalty_score ?? null,
    missing_policy: "null_with_coverage", quality_gate: m.quality_gate, revision: m.revision ?? 1, status: m.status ?? "active", created_at: m.status === "draft" ? vn("2026-11-26", "10:00") : CREATED, version: 1,
    description: m.description, formula: m.formula, measure_kind: m.measure_kind, job_families: m.families, supersedes_id: m.supersedes_id ?? null, created_by: m.status === "draft" ? "usr_lan" : "usr_lan",
    approved_by: m.status === "draft" ? null : "usr_bao", approved_at: m.status === "draft" ? null : vn("2026-10-10", "15:00"), updated_at: m.status === "draft" ? vn("2026-11-26", "10:00") : vn("2026-11-10", "09:00")
  })));

  // ---------- scorecard kỳ 2026-11 ----------
  const salesCodes = [...Array.from({ length: 18 }, (_, i) => `NV${pad(i + 1)}`), "NV019", "NV020"];
  const mktCodes = Array.from({ length: 16 }, (_, i) => `NV${pad(37 + i)}`);
  const opsCodes = Array.from({ length: 14 }, (_, i) => `NV${pad(105 + i)}`);
  const tplOf = (e: Emp) => (e.unit_id.startsWith("u_sales") ? G6_TEMPLATES[0] : e.unit_id === "u_mkt" ? G6_TEMPLATES[1] : G6_TEMPLATES[2]);

  const SPECIAL: Record<string, Record<string, ObsPlan>> = {
    NV001: { md_revenue: { value: "110000000", sample: null }, md_quality: { value: "0.855", numerator: "171", denominator: "200", sample: 200 }, md_ontime: { value: "0.9", numerator: "45", denominator: "50", sample: 50 } },
    NV003: { md_revenue: { value: "110000000" }, md_quality: { value: null, status: "missing", missing_reason: "Nguồn QA chưa đồng bộ mẫu chấm tháng 11/2026 (bảng chấm chưa xuất)" }, md_ontime: { value: "0.9", numerator: "45", denominator: "50", sample: 50 } },
    NV004: { md_quality: { value: "0.9", numerator: "9", denominator: "10", sample: 10 } },
    NV010: { md_revenue: { value: "96500000", status: "disputed", disputed_reason: "Nhân viên phản biện: thiếu 2 giao dịch đã thu ngày 29/11 (GD-1129-A, GD-1129-B) chưa đồng bộ từ CRM" } },
    NV013: { md_revenue: { value: "0", sample: null } },
    NV047: { md_cpl: { value: "231000", numerator: "9240000", denominator: "40", sample: 40, status: "stale" } },
    NV050: { md_mql: { value: null, status: "missing", missing_reason: "Ánh xạ nguồn lead của chiến dịch tháng 11 chưa được duyệt; CRM chưa trả số liệu" } },
    NV108: { md_complaint: { value: "0", numerator: "0", denominator: "120", sample: 120 } },
    NV110: { md_csat: { value: null, status: "missing", missing_reason: "Khảo sát sau hỗ trợ ca chiều chưa đồng bộ (công cụ khảo sát đổi mẫu)" } },
    NV115: { md_complaint: { value: "0.05", numerator: "1", denominator: "20", sample: 20 } }
  };

  const gen = (md: MD, target: string | null): ObsPlan => {
    switch (md.id) {
      case "md_revenue": return { value: String(int(r, 85, 128) * 1_000_000 + int(r, 0, 9) * 100_000) };
      case "md_quality": { const d = int(r, 40, 90); const n = Math.min(d, Math.round(d * (0.88 + r() * 0.1))); return { value: dstr(D(n).div(d).toDecimalPlaces(4)), numerator: String(n), denominator: String(d), sample: d }; }
      case "md_ontime": { const d = int(r, 40, 70); const n = Math.min(d, Math.round(d * (0.84 + r() * 0.15))); return { value: dstr(D(n).div(d).toDecimalPlaces(4)), numerator: String(n), denominator: String(d), sample: d }; }
      case "md_mql": return { value: String(int(r, 100, 150)) };
      case "md_cpl": { const n = int(r, 35, 60); const cost = n * int(r, 200, 290) * 1000; return { value: dstr(D(cost).div(n).toDecimalPlaces(0)), numerator: String(cost), denominator: String(n), sample: n }; }
      case "md_campaign": return { value: String(int(r, 80, 100)) };
      case "md_csat": { const n = int(r, 25, 60); return { value: dstr(D(int(r, 440, 490)).div(100)), sample: n }; }
      case "md_complaint": { const d = int(r, 80, 200); const n = int(r, 0, 4) || 1; return { value: dstr(D(n).div(d).toDecimalPlaces(4)), numerator: String(n), denominator: String(d), sample: d }; }
      case "md_sla": { const d = int(r, 80, 200); const n = Math.min(d, Math.round(d * (0.86 + r() * 0.12))); return { value: dstr(D(n).div(d).toDecimalPlaces(4)), numerator: String(n), denominator: String(d), sample: d }; }
      default: return { value: target };
    }
  };

  const scorecards: Row[] = [];
  const metrics: Row[] = [];
  const observations: Row[] = [];
  const snapshotOf = (src: string) => (src.startsWith("CRM") ? "snap_crm_2026_11_30" : src.startsWith("QA") ? "snap_qa_2026_11_30" : src.startsWith("Helpdesk") ? "snap_helpdesk_2026_11_30" : src.startsWith("Ads") ? "snap_ads_2026_11_28" : src.startsWith("Khảo sát") ? "snap_survey_2026_11_30" : "snap_project_2026_11_30");
  const notAck = new Set(["NV016", "NV116"]);

  for (const code of [...salesCodes, ...mktCodes, ...opsCodes]) {
    const e = E(code);
    const tpl = tplOf(e);
    const lc = code.toLowerCase();
    const scId = `sc_${lc}_2026_11`;
    const entries: { metric: MetricSpec; weight: string; observation: Observation }[] = [];
    tpl.items.forEach((it, idx) => {
      const md = mdById.get(it.metric_id)!;
      const smId = `scm_${lc}_2026_11_${idx + 1}`;
      metrics.push({ id: smId, tenant_id: T, scorecard_id: scId, metric_definition_id: md.id, weight: it.weight, target: it.target, normalization: "definition", effective_from: "2026-11-01", effective_to: null, note: it.note, sort_order: idx + 1, change_request_id: null });
      const plan = SPECIAL[code]?.[md.id] ?? gen(md, it.target);
      const status = plan.status ?? "fresh";
      const snap = snapshotOf(md.source);
      const sourceKey = `${md.source}:${code}:${md.code}:2026-11-01:2026-11-30`;
      const base = { tenant_id: T, scorecard_metric_id: smId, value: plan.value, numerator: plan.numerator ?? null, denominator: plan.denominator ?? null, sample_size: plan.sample ?? null, source_snapshot_id: status === "missing" ? null : snap, source_key: sourceKey, window_from: "2026-11-01", window_to: "2026-11-30", missing_reason: plan.missing_reason ?? null, source: md.source, source_ref: status === "missing" ? null : `${snap}:${code}` };
      if (status === "disputed") {
        observations.push({ ...base, id: `obs_${lc}_2026_11_${idx + 1}_r1`, source_status: "fresh", revision: 1, recorded_by: "system:crm_sync", created_at: vn("2026-12-01", "06:00"), revision_reason: null });
        observations.push({ ...base, id: `obs_${lc}_2026_11_${idx + 1}_r2`, source_status: "disputed", revision: 2, recorded_by: "usr_nam", created_at: vn("2026-12-01", "15:20"), revision_reason: plan.disputed_reason ?? "Đang phản biện" });
      } else {
        observations.push({ ...base, id: `obs_${lc}_2026_11_${idx + 1}_r1`, source_status: status, revision: 1, recorded_by: "system:source_sync", created_at: status === "stale" ? vn("2026-11-28", "06:00") : vn("2026-12-01", "06:00"), revision_reason: null });
      }
      entries.push({ metric: specOf(md, it.target), weight: it.weight, observation: { value: plan.value, sample_size: plan.sample ?? null, missing_reason: plan.missing_reason ?? null, source_status: status } });
    });
    const s = scoreScorecard(entries);
    const finalized = mktCodes.slice(0, 8).includes(code);
    scorecards.push({
      id: scId, tenant_id: T, legal_entity_id: LE, employment_id: e.employment_id, period: "2026-11", title: `Scorecard tháng 11/2026 · ${tpl.name}`, status: finalized ? "reviewed_final" : "frozen",
      effective_from: "2026-11-01", acknowledgement_policy: "required", acknowledged_at: notAck.has(code) ? null : vn("2026-11-0" + (1 + (Number(code.slice(2)) % 3)), "10:37"), acknowledged_by: notAck.has(code) ? null : `emp:${e.employment_id}`,
      coverage: s.coverage, observed_subtotal: s.observed_subtotal, final_score: s.final_score, score_status: s.status, score_reason: s.reason, scored_at: vn("2026-12-01", "06:30"),
      bonus_eligible: s.status === "final", created_by: e.unit_id === "u_mkt" ? "usr_my" : e.unit_id === "u_sales_hn" ? "usr_nam" : "usr_lan", created_at: vn("2026-10-28", "10:00"), version: finalized ? 4 : 3,
      template_code: tpl.code, job_family: tpl.family, activated_by: e.unit_id === "u_mkt" ? "usr_my" : e.unit_id === "u_sales_hn" ? "usr_nam" : "usr_lan", activated_at: vn("2026-11-01", "10:24"),
      finalized_by: finalized ? "usr_lan" : null, finalized_at: finalized ? vn("2026-11-30", "16:00") : null, updated_at: vn("2026-12-01", "06:30")
    });
  }

  // ---------- scorecard kỳ 2026-12 (đang giao) ----------
  const approvals: Row[] = [];
  const decisions: Row[] = [];
  const mkApproval = (a: Row, decided?: { by: string; at: string }) => {
    approvals.push({ tenant_id: T, legal_entity_id: LE, subject_version: 1, beneficiary_hash: null, totals_hash: null, summary: null, scope: { legal_entity_id: LE }, assignee_id: null, stage: "approve", due_at: null, expires_at: null, updated_at: a.created_at, version: 1, ...a });
    if (decided) decisions.push({ id: `apd_${a.id}`, tenant_id: T, request_id: a.id, decided_by: decided.by, decision: "approved", reason: null, subject_hash: a.subject_hash, delegated_from: null, decided_at: decided.at });
  };
  const dec: { code: string; status: string; weights?: string[]; ack?: boolean; approval?: "pending" | "approved"; by: string }[] = [
    { code: "NV001", status: "active", ack: true, by: "usr_nam" },
    { code: "NV005", status: "draft", approval: "pending", by: "usr_nam" },
    { code: "NV006", status: "reviewed", approval: "approved", by: "usr_nam" },
    { code: "NV012", status: "draft", weights: ["0.5", "0.2", "0.2"], by: "usr_nam" },
    { code: "NV038", status: "active", ack: false, by: "usr_my" }
  ];
  for (const d of dec) {
    const e = E(d.code);
    const tpl = tplOf(e);
    const lc = d.code.toLowerCase();
    const scId = `sc_${lc}_2026_12`;
    const ms = tpl.items.map((it, idx) => ({ id: `scm_${lc}_2026_12_${idx + 1}`, tenant_id: T, scorecard_id: scId, metric_definition_id: it.metric_id, weight: d.weights?.[idx] ?? it.weight, target: it.target, normalization: "definition", effective_from: "2026-12-01", effective_to: null, note: it.note, sort_order: idx + 1, change_request_id: null }));
    metrics.push(...ms);
    const version = d.status === "active" ? 3 : d.status === "reviewed" ? 2 : 1;
    const sc = { id: scId, employment_id: e.employment_id, period: "2026-12", effective_from: "2026-12-01" };
    scorecards.push({
      id: scId, tenant_id: T, legal_entity_id: LE, employment_id: e.employment_id, period: "2026-12", title: `Scorecard tháng 12/2026 · ${tpl.name}`, status: d.status, effective_from: "2026-12-01", acknowledgement_policy: "required",
      acknowledged_at: d.ack ? vn("2026-12-01", "10:37") : null, acknowledged_by: d.ack ? `emp:${e.employment_id}` : null, coverage: d.status === "active" ? "0" : null, observed_subtotal: d.status === "active" ? "0" : null, final_score: null,
      score_status: d.status === "active" ? "incomplete" : null, score_reason: d.status === "active" ? "Kỳ đang diễn ra; chưa có quan sát được chốt" : null, scored_at: null, bonus_eligible: false, created_by: d.by, created_at: vn("2026-11-25", "14:20"), version,
      template_code: tpl.code, job_family: tpl.family, activated_by: d.status === "active" ? d.by : null, activated_at: d.status === "active" ? vn("2026-12-01", "08:30") : null, finalized_by: null, finalized_at: null, updated_at: vn("2026-12-01", "08:30")
    });
    if (d.approval) {
      mkApproval({ id: `apr_sc_${lc}_2026_12`, kind: "scorecard", subject_type: "scorecard", subject_id: scId, subject_version: d.approval === "pending" ? 1 : 1, subject_hash: g6ScorecardHash(sc, ms.map((m) => ({ id: m.id, metric_definition_id: m.metric_definition_id, weight: m.weight, target: m.target, normalization: m.normalization }))), title: `Duyệt scorecard tháng 12/2026 · ${d.code}`, summary: `${tpl.items.length} KPI, tổng trọng số 100%`, requested_by: d.by, requested_for_employment_id: e.employment_id, assignee_role: "hr_ops", state: d.approval, due_at: vn("2026-12-04", "17:00"), created_at: vn("2026-11-26", "10:24") }, d.approval === "approved" ? { by: "usr_lan", at: vn("2026-11-27", "09:10") } : undefined);
    }
  }

  // Đề xuất đổi mục tiêu giữa kỳ (hiệu lực tương lai) đang chờ duyệt
  const tcr = { id: "tcr_nv001_2026_12_rev", scorecard_metric_id: "scm_nv001_2026_12_1", proposed_target: "110000000", effective_from: "2026-12-15" };
  add("target_change_requests", [{ id: tcr.id, tenant_id: T, legal_entity_id: LE, scorecard_id: "sc_nv001_2026_12", scorecard_metric_id: tcr.scorecard_metric_id, metric_definition_id: "md_revenue", employment_id: "emp_nv001", current_target: "100000000", proposed_target: tcr.proposed_target, effective_from: tcr.effective_from, reason: "Nhận thêm 6 khách hàng chuyển giao từ nhân sự nghỉ việc (NV121); điều chỉnh từ ngày 15/12, không hồi tố", state: "pending", approval_id: "apr_tcr_nv001_2026_12_rev", new_scorecard_metric_id: null, requested_by: "usr_nam", decided_at: null, created_at: vn("2026-12-01", "14:20"), version: 1 }]);
  mkApproval({ id: "apr_tcr_nv001_2026_12_rev", kind: "target_change", subject_type: "target_change_request", subject_id: tcr.id, subject_hash: g6TargetChangeHash(tcr), title: "Đổi mục tiêu doanh thu NV001 từ 15/12/2026", summary: "100.000.000 đ → 110.000.000 đ (+10%), hiệu lực tương lai", requested_by: "usr_nam", requested_for_employment_id: "emp_nv001", assignee_role: "hr_ops", state: "pending", due_at: vn("2026-12-10", "17:00"), created_at: vn("2026-12-01", "14:20") });

  add("scorecards", scorecards);
  add("scorecard_metrics", metrics);
  add("metric_observations", observations);

  // ---------- OKR Q4/2026 ----------
  const oq = { period: "2026-Q4", period_from: "2026-10-01", period_to: "2026-12-31" };
  const obj = (o: Row) => ({ tenant_id: T, legal_entity_id: LE, ...oq, description: null, progress_note: null, baseline_hash: null, approved_by: "usr_bao", approved_at: vn("2026-10-03", "10:00"), created_by: "usr_lan", created_at: vn("2026-10-01", "09:00"), updated_at: vn("2026-12-01", "09:00"), version: 2, status: "active", unit_id: null, parent_id: null, ...o });
  add("objectives", [
    obj({ id: "obj_company_growth", level: "company", alignment_type: "root", title: "Thúc đẩy tăng trưởng kinh doanh", description: "Tăng doanh thu đã thu, nâng chất lượng dịch vụ và mở rộng khách hàng mới trong Q4/2026.", owner_employment_id: "emp_nv036", progress: "0.62", progress_note: "Owner đánh giá ngày 01/12/2026; không cộng tự động từ các KR khác đơn vị", baseline_hash: "base:okr_company_q4_v1" }),
    obj({ id: "obj_sales_hn", parent_id: "obj_company_growth", level: "unit", alignment_type: "cascade", unit_id: "u_sales_hn", title: "Tăng trưởng doanh thu kênh Kinh doanh Hà Nội", owner_employment_id: "emp_nv002", progress: "0.64", progress_note: "Theo KR doanh thu đã thu của nhóm", baseline_hash: "base:okr_sales_hn_q4_v1", approved_by: "usr_lan" }),
    obj({ id: "obj_nv001_clients", parent_id: "obj_sales_hn", level: "individual", alignment_type: "contribute", unit_id: "u_sales_hn", title: "Phát triển 50 khách hàng mới", owner_employment_id: "emp_nv001", progress: "0.6", baseline_hash: "base:okr_nv001_q4_v1", approved_by: "usr_nam", created_by: "usr_nam" }),
    obj({ id: "obj_ops_quality", parent_id: "obj_company_growth", level: "unit", alignment_type: "cascade", unit_id: "u_ops", title: "Nâng cao trải nghiệm và chất lượng dịch vụ", owner_employment_id: "emp_nv091", progress: "0.7", baseline_hash: "base:okr_ops_q4_v1", approved_by: "usr_bao" }),
    obj({ id: "obj_nv105_csat", parent_id: "obj_ops_quality", level: "individual", alignment_type: "contribute", unit_id: "u_ops", title: "Đạt điểm hài lòng dịch vụ ≥ 4,6", owner_employment_id: "emp_nv105", progress: "0.7", baseline_hash: "base:okr_nv105_q4_v1", approved_by: "usr_lan" }),
    obj({ id: "obj_mkt_mql", parent_id: "obj_company_growth", level: "unit", alignment_type: "support", unit_id: "u_mkt", title: "Tăng lead đủ điều kiện bàn giao cho Kinh doanh", owner_employment_id: "emp_nv037", status: "draft", progress: null, approved_by: null, approved_at: null, created_by: "usr_my", created_at: vn("2026-11-28", "10:00"), version: 1 })
  ]);
  const kr = (k: Row) => ({ tenant_id: T, metric_definition_id: null, baseline: "0", current_as_of: "2026-12-01", created_at: vn("2026-10-01", "09:00"), version: 1, direction: "increase", ...k });
  add("key_results", [
    kr({ id: "kr_company_revenue", objective_id: "obj_company_growth", code: "KR1", title: "Tăng doanh thu đã thu", metric_definition_id: "md_revenue", unit_label: "tỷ VND", target: "40", current_value: "24", source: "CRM (doanh thu đã thu)", owner_employment_id: "emp_nv036", sort_order: 1 }),
    kr({ id: "kr_company_csat", objective_id: "obj_company_growth", code: "KR2", title: "Nâng cao chất lượng dịch vụ", metric_definition_id: "md_csat", unit_label: "điểm hài lòng (thang 5)", baseline: "4", target: "4.5", current_value: "4.39", source: "Khảo sát sau hỗ trợ", owner_employment_id: "emp_nv036", sort_order: 2 }),
    kr({ id: "kr_company_newclients", objective_id: "obj_company_growth", code: "KR3", title: "Mở rộng khách hàng mới", unit_label: "khách hàng", target: "1200", current_value: "624", source: "CRM (khách hàng mới đã thu tiền)", owner_employment_id: "emp_nv036", sort_order: 3 }),
    kr({ id: "kr_sales_hn_revenue", objective_id: "obj_sales_hn", code: "KR1", title: "Doanh thu đã thu nhóm Hà Nội", metric_definition_id: "md_revenue", unit_label: "tỷ VND", target: "14", current_value: "8.96", source: "CRM (doanh thu đã thu)", owner_employment_id: "emp_nv002", sort_order: 1 }),
    kr({ id: "kr_nv001_clients", objective_id: "obj_nv001_clients", code: "KR1", title: "Khách hàng mới đã thu tiền", unit_label: "khách hàng", target: "50", current_value: "30", source: "CRM", owner_employment_id: "emp_nv001", sort_order: 1 }),
    kr({ id: "kr_ops_csat", objective_id: "obj_ops_quality", code: "KR1", title: "CSAT trung bình toàn khối", metric_definition_id: "md_csat", unit_label: "điểm (thang 5)", baseline: "4.2", target: "4.6", current_value: "4.48", source: "Khảo sát sau hỗ trợ", owner_employment_id: "emp_nv091", sort_order: 1 }),
    kr({ id: "kr_ops_complaint", objective_id: "obj_ops_quality", code: "KR2", title: "Giảm tỷ lệ khiếu nại hợp lệ", metric_definition_id: "md_complaint", unit_label: "% phiên hỗ trợ", direction: "decrease", baseline: "3", target: "2", current_value: "2.3", source: "Helpdesk", owner_employment_id: "emp_nv091", sort_order: 2 }),
    kr({ id: "kr_nv105_csat", objective_id: "obj_nv105_csat", code: "KR1", title: "CSAT cá nhân", metric_definition_id: "md_csat", unit_label: "điểm (thang 5)", baseline: "4.2", target: "4.6", current_value: "4.48", source: "Khảo sát sau hỗ trợ", owner_employment_id: "emp_nv105", sort_order: 1 }),
    kr({ id: "kr_mkt_mql", objective_id: "obj_mkt_mql", code: "KR1", title: "MQL được Kinh doanh chấp nhận", metric_definition_id: "md_mql", unit_label: "lead", target: "1500", current_value: null, current_as_of: null, source: "CRM", owner_employment_id: "emp_nv037", sort_order: 1 })
  ]);

  // ---------- bằng chứng, check-in, bình luận ----------
  const ev = (id: string, emp: string, kind: string, title: string, source: string, status: string, at: string, extra: Row = {}) => ({ id, tenant_id: T, legal_entity_id: LE, employment_id: emp, kind, title, source, source_ref: null, captured_at: at, window_from: null, window_to: null, status, injection_flag: false, created_by: "system:source_sync", created_at: at, ...extra });
  add("performance_evidence", [
    ev("ev_nv001_crm_w2", "emp_nv001", "crm_snapshot", "Ảnh chụp CRM: cơ hội mới tuần 09-15/11/2026", "CRM", "verified", vn("2026-11-15", "14:20"), { source_ref: "snap_crm_2026_11_15", window_from: "2026-11-09", window_to: "2026-11-15" }),
    ev("ev_nv001_meetings_w2", "emp_nv001", "document", "Danh sách cuộc gặp khách hàng (lịch và ghi chú)", "CRM", "verified", vn("2026-11-15", "14:25"), { window_from: "2026-11-09", window_to: "2026-11-15" }),
    ev("ev_nv001_proposal_w2", "emp_nv001", "document", "Đề xuất đã gửi: 3; cần bổ sung 1 đề xuất để đạt mục tiêu tuần", "CRM", "missing", vn("2026-11-15", "14:30"), { created_by: "usr_linh" }),
    ev("ev_nv001_crm_11", "emp_nv001", "crm_snapshot", "Doanh thu đã thu tháng 11/2026 (snapshot CRM 30/11)", "CRM", "verified", vn("2026-12-01", "06:00"), { source_ref: "snap_crm_2026_11_30", window_from: "2026-11-01", window_to: "2026-11-30" }),
    ev("ev_nv007_crm_11", "emp_nv007", "crm_snapshot", "Doanh thu đã thu tháng 10-11/2026 (CRM)", "CRM", "verified", vn("2026-12-01", "06:00"), { source_ref: "snap_crm_2026_11_30" }),
    ev("ev_nv007_report_11", "emp_nv007", "document", "Báo cáo kết quả bán hàng tháng 11/2026.pdf", "Nhân viên tải lên", "submitted", vn("2026-11-30", "10:00"), { created_by: "emp_nv007" }),
    ev("ev_nv007_notes", "emp_nv007", "note", "Ghi chú hoạt động khách hàng.txt", "Nhân viên tải lên", "submitted", vn("2026-11-30", "10:05"), { created_by: "emp_nv007" }),
    ev("ev_nv010_dispute", "emp_nv010", "document", "Phiếu thu GD-1129-A và GD-1129-B (bản chụp)", "Nhân viên tải lên", "submitted", vn("2026-12-01", "15:10"), { created_by: "emp_nv010" }),
    ev("ev_nv038_cert", "emp_nv038", "course_certificate", "Chứng nhận hoàn thành khoá Phân tích hiệu quả chiến dịch (e-learning)", "LMS (giả lập)", "verified", vn("2026-11-28", "16:00")),
    ev("ev_nv038_campaign_1", "emp_nv038", "work_sample", "Báo cáo chiến dịch thử nghiệm số 1 (bản nháp, chưa được mentor nhận xét)", "Nhân viên tải lên", "submitted", vn("2026-12-01", "17:00"), { created_by: "emp_nv038" })
  ]);
  const ck = (id: string, wf: string, wt: string, summary: string, blocker: string | null, conf: string, evs: string[], at: string) => ({ id, tenant_id: T, legal_entity_id: LE, scorecard_id: "sc_nv001_2026_11", employment_id: "emp_nv001", scorecard_version: 3, week_from: wf, week_to: wt, summary, blocker, confidence: conf, evidence_ids: evs, author_role: "employee", submitted_by: "usr_linh", submitted_at: at });
  add("performance_checkins", [
    ck("ckin_nv001_w1", "2026-11-02", "2026-11-08", "Bắt đầu kỳ: đã liên hệ 18 khách hàng tiềm năng, chốt 2 hợp đồng nhỏ.", null, "high", [], vn("2026-11-08", "17:10")),
    ck("ckin_nv001_w2", "2026-11-09", "2026-11-15", "Cập nhật kết quả tuần 2, đính kèm bằng chứng CRM.", "Thị trường chậm lại: khách hàng kéo dài thời gian xem xét nên số đề xuất chưa đạt mục tiêu tuần (3/4).", "medium", ["ev_nv001_crm_w2", "ev_nv001_meetings_w2", "ev_nv001_proposal_w2"], vn("2026-11-15", "14:35")),
    ck("ckin_nv001_w3", "2026-11-16", "2026-11-22", "Bổ sung đề xuất còn thiếu, 2 khách hàng chuyển sang giai đoạn thương lượng.", null, "medium", [], vn("2026-11-22", "16:40")),
    ck("ckin_nv001_w4", "2026-11-23", "2026-11-29", "Chốt 3 hợp đồng, doanh thu đã thu vượt mục tiêu tháng.", null, "high", ["ev_nv001_crm_11"], vn("2026-11-29", "17:30"))
  ]);
  const cm = (id: string, emp: string, kind: string, role: string, user: string, name: string, body: string, at: string, extra: Row = {}) => ({ id, tenant_id: T, legal_entity_id: LE, employment_id: emp, scorecard_id: null, checkin_id: null, observation_id: null, kind, author_user_id: user, author_name: name, author_role: role, body, injection_flag: false, created_at: at, ...extra });
  add("performance_comments", [
    cm("pcm_nv001_w2_coach", "emp_nv001", "coaching", "manager", "usr_nam", "Vũ Hải Nam", "Tập trung rút ngắn chu kỳ chốt, chủ động follow-up các cơ hội đang ở giai đoạn xem xét. Chuẩn bị thêm 1 phương án đề xuất phù hợp nhu cầu khách hàng tuần tới.", vn("2026-11-15", "16:10"), { scorecard_id: "sc_nv001_2026_11", checkin_id: "ckin_nv001_w2" }),
    cm("pcm_nv001_w4_emp", "emp_nv001", "comment", "employee", "usr_linh", "Hoàng Mai Linh", "Đã đính kèm snapshot CRM 30/11. Hai hợp đồng thu tiền ngày 30/11 đã có phiếu thu.", vn("2026-11-29", "17:35"), { scorecard_id: "sc_nv001_2026_11", checkin_id: "ckin_nv001_w4" }),
    cm("pcm_nv010_dispute", "emp_nv010", "dispute", "employee", "usr_nam", "Vũ Hải Nam (ghi nhận thay nhân viên)", "Phản biện doanh thu tháng 11: thiếu 2 giao dịch đã thu ngày 29/11 (GD-1129-A, GD-1129-B). Đính kèm phiếu thu.", vn("2026-12-01", "15:20"), { scorecard_id: "sc_nv010_2026_11", observation_id: "obs_nv010_2026_11_1_r2" }),
    cm("pcm_nv003_system", "emp_nv003", "system", "system", "system:source_sync", "Đồng bộ nguồn", "Nguồn QA chưa có mẫu chấm tháng 11/2026; KPI chất lượng giữ N/A, điểm cuối để trống.", vn("2026-12-01", "06:30"), { scorecard_id: "sc_nv003_2026_11" })
  ]);

  // ---------- đánh giá 2026 H2 ----------
  const criteria = [
    { code: "ket_qua", name: "Định hướng kết quả", description: "Hoàn thành mục tiêu, đảm bảo chất lượng." },
    { code: "hop_tac", name: "Hợp tác và phối hợp", description: "Làm việc hiệu quả với nhóm và liên phòng ban." },
    { code: "giai_quyet", name: "Giải quyết vấn đề", description: "Phân tích, đề xuất và triển khai giải pháp." },
    { code: "chu_dong", name: "Chủ động và trách nhiệm", description: "Tự giác, theo sát và chịu trách nhiệm." },
    { code: "hoc_hoi", name: "Học hỏi và phát triển", description: "Nâng cao năng lực, chia sẻ kiến thức." }
  ];
  add("review_rubrics", [{ id: "rb_core_2026", tenant_id: T, legal_entity_id: LE, code: "CORE-2026", name: "Khung năng lực chung 2026", scale_min: 1, scale_max: 5, criteria: { items: criteria }, status: "active", created_at: vn("2026-09-15", "09:00") }]);
  add("review_cycles", [{ id: "rc_2026_h2", tenant_id: T, legal_entity_id: LE, code: "REV-2026-H2", name: "Đánh giá định kỳ 2026 H2 (Kinh doanh Hà Nội)", period_from: "2026-07-01", period_to: "2026-12-31", open_date: "2026-11-01", close_date: "2026-12-15", rubric_id: "rb_core_2026", status: "open", peer_threshold: 5, eligibility: { units: ["u_sales_hn"], min_tenure_days: 90, exclude_statuses: ["prehire", "ended"], note: "Nhân sự chính thức Kinh doanh Hà Nội, làm việc từ 90 ngày" }, privacy_notice: "Phản hồi đồng nghiệp chỉ hiển thị dạng tổng hợp khi đủ tối thiểu 5 phản hồi. Nội dung tự do có thể giúp nhận diện người viết; hệ thống không cam kết ẩn danh tuyệt đối.", created_by: "usr_lan", created_at: vn("2026-10-25", "09:00"), version: 2 }]);

  const subjects = Array.from({ length: 18 }, (_, i) => `NV${pad(i + 1)}`);
  const reviews: Row[] = [];
  const assigns: Row[] = [];
  const responses: Row[] = [];
  const mgrRating: Record<string, { overall: string; ratings: number[]; evidence: boolean[] }> = {
    NV003: { overall: "3.5", ratings: [4, 3, 3, 4, 3], evidence: [true, true, true, true, true] },
    NV005: { overall: "4", ratings: [4, 4, 4, 4, 4], evidence: [true, true, true, true, true] },
    NV006: { overall: "3", ratings: [3, 3, 3, 3, 3], evidence: [true, true, true, true, false] },
    NV007: { overall: "3.5", ratings: [3, 4, 3, 4, 3], evidence: [true, true, true, true, true] },
    NV008: { overall: "3.5", ratings: [4, 3, 3, 4, 3], evidence: [true, true, true, false, false] },
    NV009: { overall: "4", ratings: [4, 4, 4, 4, 4], evidence: [true, true, true, true, true] }
  };
  const peerPlan: Record<string, { assigned: string[]; submitted: string[] }> = {
    NV001: { assigned: ["NV005", "NV006", "NV009", "NV011", "NV014"], submitted: ["NV005", "NV006", "NV009"] },
    NV003: { assigned: ["NV004", "NV005", "NV006", "NV007", "NV008"], submitted: ["NV004", "NV005", "NV006", "NV007", "NV008"] },
    NV005: { assigned: ["NV001", "NV003", "NV004", "NV006", "NV007", "NV008"], submitted: ["NV001", "NV003", "NV004", "NV006", "NV007", "NV008"] }
  };
  const selfDone = new Set(["NV001", "NV003", "NV005", "NV006", "NV007", "NV008", "NV009", "NV011"]);
  const evText = ["Hoàn thành 2 đầu việc đúng hạn, đạt chất lượng.", "Phối hợp liên phòng ban xử lý yêu cầu trong Q4.", "Đề xuất 1 phương án tối ưu quy trình và đang triển khai.", "Chủ động nhận thêm đầu việc khi nhóm thiếu nguồn lực.", "Hoàn thành 1 khoá học và chia sẻ lại cho nhóm."];
  const ratingsJson = (vals: (number | null)[], evidence: boolean[]) => ({ items: criteria.map((c, i) => ({ criterion: c.code, rating: vals[i], evidence: evidence[i] ? evText[i] : null })) });
  const respHash = (id: string, overall: string | null, vals: (number | null)[]) => proposalHash({ id, overall, vals });
  let respN = 0;
  const addResp = (rvId: string, asg: Row, overall: string | null, vals: (number | null)[], evidence: boolean[], comment: string | null, at: string) => {
    respN++;
    const id = `rr_${String(asg.id).slice(4)}`;
    responses.push({ id, tenant_id: T, cycle_id: "rc_2026_h2", review_id: rvId, assignment_id: asg.id, employment_id: asg.employment_id, reviewer_employment_id: asg.reviewer_employment_id, reviewer_role: asg.reviewer_role, ratings: ratingsJson(vals, evidence), overall_rating: overall, comment, evidence_ids: [], response_hash: respHash(id, overall, vals), injection_flag: false, submitted_at: at });
    asg.status = "submitted";
  };
  for (const code of subjects) {
    const e = E(code);
    const lc = code.toLowerCase();
    const rvId = `rv_${lc}_2026h2`;
    const mgr = mgrRating[code];
    let status = "draft";
    let proposed: string | null = null;
    let final: string | null = null;
    if (mgr) { status = "submitted"; proposed = mgr.overall; }
    if (code === "NV007") { status = "appealed"; final = "3"; }
    reviews.push({ id: rvId, tenant_id: T, legal_entity_id: LE, cycle_id: "rc_2026_h2", employment_id: e.employment_id, job_family: "Kinh doanh", status, proposed_rating: proposed, final_rating: final, final_reviewer_id: code === "NV007" ? "usr_lan" : null, final_reason: code === "NV007" ? "Chốt sau hiệu chỉnh nhóm Kinh doanh: hai trên năm mục tiêu chính chưa đạt, đối chiếu báo cáo CRM tháng 10-11" : null, finalized_at: code === "NV007" ? vn("2026-11-28", "16:00") : null, created_at: vn("2026-11-01", "08:00"), updated_at: vn("2026-11-30", "10:10"), version: code === "NV007" ? 5 : mgr ? 2 : 1 });
    const managerEmp = code === "NV002" ? "emp_nv036" : "emp_nv002";
    const selfA: Row = { id: `ras_${lc}_self`, tenant_id: T, cycle_id: "rc_2026_h2", review_id: rvId, employment_id: e.employment_id, reviewer_employment_id: e.employment_id, reviewer_role: "self", status: "pending", due_date: "2026-11-20", created_at: vn("2026-11-01", "08:00") };
    const mgrA: Row = { id: `ras_${lc}_mgr`, tenant_id: T, cycle_id: "rc_2026_h2", review_id: rvId, employment_id: e.employment_id, reviewer_employment_id: managerEmp, reviewer_role: "manager", status: "pending", due_date: "2026-12-10", created_at: vn("2026-11-01", "08:00") };
    assigns.push(selfA, mgrA);
    if (selfDone.has(code)) {
      const vals = code === "NV001" ? [4, 4, 3, 4, 5] : [int(r, 3, 5), int(r, 3, 5), int(r, 3, 4), int(r, 3, 5), int(r, 3, 5)];
      addResp(rvId, selfA, null, vals, [true, true, true, true, true], code === "NV001" ? "Tự đánh giá kỳ 2026 H2: hoàn thành mục tiêu doanh thu, cần cải thiện giải quyết vấn đề." : null, vn("2026-11-10", "09:00"));
    }
    if (mgr) addResp(rvId, mgrA, mgr.overall, mgr.ratings, mgr.evidence, "Đánh giá của quản lý trực tiếp, đối chiếu scorecard và check-in hằng tuần.", vn("2026-11-25", "15:00"));
    const plan = peerPlan[code] ?? { assigned: subjects.filter((c) => c !== code && c !== "NV002").slice(0, 5), submitted: [] };
    for (const p of plan.assigned) {
      const a: Row = { id: `ras_${lc}_peer_${p.toLowerCase()}`, tenant_id: T, cycle_id: "rc_2026_h2", review_id: rvId, employment_id: e.employment_id, reviewer_employment_id: E(p).employment_id, reviewer_role: "peer", status: "pending", due_date: "2026-11-30", created_at: vn("2026-11-01", "08:00") };
      assigns.push(a);
      if (plan.submitted.includes(p)) addResp(rvId, a, null, [int(r, 3, 5), int(r, 3, 5), int(r, 3, 5), int(r, 3, 5), int(r, 3, 5)], [false, false, false, false, false], pick3(r), vn("2026-11-2" + int(r, 0, 8), "11:00"));
    }
  }
  void respN;
  add("reviews", reviews);
  add("review_assignments", assigns);
  add("review_responses", responses);
  add("calibration_sessions", [{ id: "cs_2026h2_sales", tenant_id: T, legal_entity_id: LE, cycle_id: "rc_2026_h2", job_family: "Kinh doanh", name: "Hiệu chỉnh nhóm Kinh doanh Hà Nội 2026 H2", status: "open", facilitator_id: "usr_lan", created_at: vn("2026-11-26", "09:00") }]);
  const cd = { id: "cd_nv007_1", review_id: "rv_nv007_2026h2", from_rating: "3.5", to_rating: "3" };
  add("calibration_decisions", [{ ...cd, tenant_id: T, legal_entity_id: LE, session_id: "cs_2026h2_sales", employment_id: "emp_nv007", reason: "Hai trên năm mục tiêu chính chưa đạt; so sánh trong nhóm Kinh doanh Hà Nội và báo cáo CRM tháng 10-11", evidence_ids: ["ev_nv007_crm_11"], factors: ["kpi_scorecard", "manager_evidence"], state: "applied", approval_id: "apr_cal_nv007_1", proposed_by: "usr_lan", decided_by: "usr_bao", created_at: vn("2026-11-27", "10:00"), decided_at: vn("2026-11-27", "15:00") }]);
  mkApproval({ id: "apr_cal_nv007_1", kind: "calibration", subject_type: "calibration_decision", subject_id: cd.id, subject_version: 3, subject_hash: g6CalibrationHash(cd, 3), title: "Hiệu chỉnh đánh giá NV007: 3,5 → 3,0", summary: "Có lý do và bằng chứng CRM", requested_by: "usr_lan", requested_for_employment_id: "emp_nv007", assignee_role: "ceo", state: "approved", created_at: vn("2026-11-27", "10:00") }, { by: "usr_bao", at: vn("2026-11-27", "15:00") });
  add("performance_appeals", [{ id: "apl_nv007_1", tenant_id: T, legal_entity_id: LE, review_id: "rv_nv007_2026h2", employment_id: "emp_nv007", reason: "Đề nghị xem xét lại điểm đánh giá 3,0/5 vì cho rằng chưa phản ánh đầy đủ kết quả công việc trong tháng 11/2026.", evidence_ids: ["ev_nv007_report_11", "ev_nv007_notes"], state: "open", rating_at_appeal: "3", outcome: null, rating_after: null, resolution: null, resolved_by: null, resolved_at: null, request_note: null, injection_flag: false, created_by: "emp_nv007", created_at: vn("2026-11-30", "10:10"), updated_at: vn("2026-11-30", "10:10"), version: 1 }]);

  // ---------- kỹ năng và phát triển ----------
  const levels = { levels: ["1 · Cần hướng dẫn", "2 · Cơ bản", "3 · Thành thạo có hỗ trợ", "4 · Thành thạo độc lập", "5 · Chuyên gia, hướng dẫn người khác"] };
  const sk = (id: string, code: string, name: string, category: string) => ({ id, tenant_id: T, legal_entity_id: LE, code, name, category, rubric: levels, status: "active", created_at: CREATED });
  add("skills", [
    sk("sk_mkt_plan", "SK-MKT-PLAN", "Lập kế hoạch Marketing", "Chuyên môn"),
    sk("sk_campaign_analytics", "SK-MKT-ANL", "Phân tích hiệu quả chiến dịch", "Chuyên môn"),
    sk("sk_content", "SK-MKT-CNT", "Sáng tạo nội dung", "Chuyên môn"),
    sk("sk_project", "SK-PM", "Quản lý dự án", "Quản lý"),
    sk("sk_communication", "SK-COM", "Giao tiếp và phối hợp", "Hành vi"),
    sk("sk_consult", "SK-SAL-CNS", "Tư vấn giải pháp", "Chuyên môn"),
    sk("sk_negotiation", "SK-SAL-NEG", "Đàm phán và chốt", "Chuyên môn"),
    sk("sk_crm", "SK-SAL-CRM", "Sử dụng CRM đúng quy trình", "Công cụ"),
    sk("sk_product", "SK-PRD", "Hiểu sản phẩm đào tạo", "Chuyên môn")
  ]);
  const req = (pos: string, skill: string, lvl: number) => ({ id: `srq_${pos}_${skill}`, tenant_id: T, legal_entity_id: LE, position_id: pos, skill_id: skill, required_level: lvl });
  const mktReq = [["sk_mkt_plan", 4], ["sk_campaign_analytics", 4], ["sk_content", 4], ["sk_project", 3], ["sk_communication", 4]] as const;
  const salesReq = [["sk_consult", 4], ["sk_negotiation", 3], ["sk_crm", 4], ["sk_communication", 4], ["sk_product", 4]] as const;
  add("skill_requirements", [
    ...["pos_mkt_content", "pos_mkt_ads", "pos_mkt_design"].flatMap((p) => mktReq.map(([s, l]) => req(p, s, l))),
    ...["pos_sales_rep", "pos_sales_lead"].flatMap((p) => salesReq.map(([s, l]) => req(p, s, l)))
  ]);
  const sa = (id: string, emp: string, skill: string, prev: number | null, lvl: number | null, at: string, extra: Row = {}) => ({ id, tenant_id: T, legal_entity_id: LE, employment_id: emp, skill_id: skill, previous_level: prev, level: lvl, proposed_level: lvl, course_completed: false, work_evidence_ids: [], work_evidence_assessed: true, method: "manager_review", reason: "Đánh giá giữa năm dựa trên sản phẩm công việc và quan sát của quản lý", assessed_by: "usr_my", assessed_at: at, ...extra });
  add("skill_assessments", [
    sa("ska_nv038_plan_1", "emp_nv038", "sk_mkt_plan", null, 3, vn("2026-10-31", "10:00")),
    sa("ska_nv038_anl_1", "emp_nv038", "sk_campaign_analytics", null, 2, vn("2026-10-31", "10:00")),
    sa("ska_nv038_cnt_1", "emp_nv038", "sk_content", null, 3, vn("2026-10-31", "10:00")),
    sa("ska_nv038_pm_1", "emp_nv038", "sk_project", null, 3, vn("2026-10-31", "10:00")),
    sa("ska_nv038_com_1", "emp_nv038", "sk_communication", null, 2, vn("2026-10-31", "10:00")),
    // Hoàn thành khoá học nhưng chưa có bằng chứng công việc được đánh giá: giữ nguyên mức 2 (T105)
    sa("ska_nv038_anl_2", "emp_nv038", "sk_campaign_analytics", 2, 2, vn("2026-11-28", "16:30"), { proposed_level: 3, course_completed: true, work_evidence_ids: [], work_evidence_assessed: false, method: "course_completion", reason: "Hoàn thành học phần nhưng chưa có bằng chứng công việc; giữ nguyên mức" }),
    sa("ska_nv001_cns_1", "emp_nv001", "sk_consult", null, 3, vn("2026-10-30", "10:00"), { assessed_by: "usr_nam" }),
    sa("ska_nv001_neg_1", "emp_nv001", "sk_negotiation", null, 3, vn("2026-10-30", "10:00"), { assessed_by: "usr_nam" }),
    sa("ska_nv001_crm_1", "emp_nv001", "sk_crm", null, 4, vn("2026-10-30", "10:00"), { assessed_by: "usr_nam" }),
    sa("ska_nv001_prd_1", "emp_nv001", "sk_product", null, 4, vn("2026-10-30", "10:00"), { assessed_by: "usr_nam" })
  ]);
  const dp = (p: Row) => ({ tenant_id: T, legal_entity_id: LE, support: null, checkin_cadence: "2 tuần/lần", status: "active", approved_by: "usr_my", approved_at: vn("2026-11-01", "10:00"), employee_ack_at: vn("2026-11-01", "14:00"), decision_note: null, created_by: "usr_my", created_at: vn("2026-10-31", "15:00"), updated_at: vn("2026-12-01", "09:00"), version: 2, ...p });
  add("development_plans", [
    dp({ id: "dp_nv038_q4", employment_id: "emp_nv038", kind: "development", title: "Kế hoạch phát triển 90 ngày", goal: "Bổ sung 3 năng lực còn thiếu, đạt mức ≥ 3/5 trong 90 ngày", period_from: "2026-11-01", period_to: "2027-01-29", owner_employment_id: "emp_nv037", support: "Khoá e-learning, coaching 1:1 hai tuần/lần, mentor nhận xét sản phẩm thực hành" }),
    dp({ id: "pip_nv049_q4", employment_id: "emp_nv049", kind: "pip", title: "Kế hoạch cải thiện hiệu suất (PIP)", goal: "Đưa chi phí trên lead và chất lượng báo cáo chiến dịch về mức yêu cầu của vị trí", period_from: "2026-11-01", period_to: "2027-01-29", owner_employment_id: "emp_nv037", support: "Đào tạo, coaching hằng tuần, phản hồi định kỳ, ghép cặp với chuyên viên quảng cáo cấp cao", checkin_cadence: "Hằng tuần", approved_by: "usr_lan", decision_note: "PIP là kế hoạch hỗ trợ có sự đồng thuận và phê duyệt của con người nhằm giúp nhân sự đạt kỳ vọng; không phải cơ chế tự động chấm dứt. Mọi quyết định lao động do người có thẩm quyền xem xét riêng, ngoài hệ thống tự động." }),
    dp({ id: "dp_nv001_q4", employment_id: "emp_nv001", kind: "development", title: "Nâng năng lực tư vấn giải pháp", goal: "Đạt mức 4/5 kỹ năng tư vấn giải pháp, có bằng chứng từ cuộc tư vấn thực tế", period_from: "2026-11-15", period_to: "2027-02-12", owner_employment_id: "emp_nv002", support: "Coaching 1:1 với trưởng nhóm, nghe lại 5 cuộc gọi mẫu", approved_by: "usr_nam", created_by: "usr_nam", employee_ack_at: vn("2026-11-16", "09:00") })
  ]);
  const da = (id: string, plan: string, kind: string, title: string, due: string, status: string, order: number, extra: Row = {}) => ({ id, tenant_id: T, plan_id: plan, skill_id: null, kind, title, success_criteria: null, due_date: due, status, evidence_ids: [], completed_at: null, sort_order: order, created_at: vn("2026-10-31", "15:00"), version: 1, ...extra });
  add("development_actions", [
    da("da_nv038_1", "dp_nv038_q4", "training", "Khoá: Phân tích hiệu quả chiến dịch (e-learning) và Sáng tạo nội dung nâng cao", "2026-11-30", "completed", 1, { skill_id: "sk_campaign_analytics", success_criteria: "Hoàn thành học phần nền tảng", evidence_ids: ["ev_nv038_cert"], completed_at: vn("2026-11-28", "16:00"), version: 2 }),
    da("da_nv038_2", "dp_nv038_q4", "practice", "Thực hiện 02 chiến dịch nhỏ theo hướng dẫn (coaching) và tối ưu hiệu quả", "2026-12-30", "in_progress", 2, { skill_id: "sk_campaign_analytics", success_criteria: "Có sản phẩm thực hành được mentor nhận xét", evidence_ids: ["ev_nv038_campaign_1"] }),
    da("da_nv038_3", "dp_nv038_q4", "work_evidence", "Báo cáo hiệu quả chiến dịch + 03 nội dung đã xuất bản + phản hồi của mentor", "2027-01-29", "not_started", 3, { skill_id: "sk_campaign_analytics", success_criteria: "Đạt mức ≥ 3/5 cho 3 kỹ năng còn thiếu" }),
    da("da_pip_nv049_1", "pip_nv049_q4", "pip_goal", "Nâng mức Phân tích hiệu quả chiến dịch", "2027-01-29", "in_progress", 1, { skill_id: "sk_campaign_analytics", success_criteria: "Đạt ≥ 3/5 và có báo cáo thực tế" }),
    da("da_pip_nv049_2", "pip_nv049_q4", "pip_goal", "Nâng mức Giao tiếp và phối hợp", "2027-01-29", "in_progress", 2, { skill_id: "sk_communication", success_criteria: "Đạt ≥ 3/5 và có phản hồi tích cực từ nhóm Kinh doanh" }),
    da("da_pip_nv049_3", "pip_nv049_q4", "pip_goal", "Nâng mức Lập kế hoạch Marketing", "2027-01-29", "not_started", 3, { skill_id: "sk_mkt_plan", success_criteria: "Đạt ≥ 3/5 và có kế hoạch được duyệt" }),
    da("da_nv001_1", "dp_nv001_q4", "coaching", "Coaching 1:1: nghe lại 5 cuộc tư vấn mẫu cùng trưởng nhóm", "2026-12-15", "in_progress", 1, { skill_id: "sk_consult", success_criteria: "Ghi chú cải thiện cho từng cuộc" }),
    da("da_nv001_2", "dp_nv001_q4", "work_evidence", "Ghi âm 3 cuộc tư vấn thực tế đạt chuẩn QA", "2027-01-31", "not_started", 2, { skill_id: "sk_consult", success_criteria: "3/3 cuộc đạt chuẩn QA, người chấm độc lập" })
  ]);
  add("coaching_notes", [
    { id: "cn_nv038_1", tenant_id: T, legal_entity_id: LE, employment_id: "emp_nv038", plan_id: "dp_nv038_q4", author_user_id: "usr_my", author_name: "Đặng Thảo My", body: "Tiến độ: đã hoàn thành 1/2 học phần theo kế hoạch. Điểm cần hỗ trợ: áp dụng phân tích dữ liệu vào chiến dịch thực tế. Thống nhất: cùng xem sản phẩm thực hành ngày 29/11/2026, điều chỉnh nếu cần.", session_date: "2026-11-15", next_session: "2026-11-29", injection_flag: false, created_at: vn("2026-11-15", "17:00") },
    { id: "cn_nv001_1", tenant_id: T, legal_entity_id: LE, employment_id: "emp_nv001", plan_id: "dp_nv001_q4", author_user_id: "usr_nam", author_name: "Vũ Hải Nam", body: "Nghe lại 2 cuộc tư vấn: cần đặt câu hỏi nhu cầu trước khi giới thiệu gói. Hẹn buổi tiếp theo ngày 06/12.", session_date: "2026-11-22", next_session: "2026-12-06", injection_flag: false, created_at: vn("2026-11-22", "17:30") }
  ]);

  add("approval_requests", approvals);
  add("approval_decisions", decisions);
  return out;
}

function pick3(r: () => number): string | null {
  const opts = [null, "Hỗ trợ nhiệt tình khi nhóm cần.", "Nên chia sẻ tiến độ sớm hơn.", "Phối hợp tốt trong các buổi gặp khách hàng.", null];
  return opts[Math.floor(r() * opts.length) % opts.length];
}
