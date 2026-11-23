/**
 * Fixtures nhóm G6: mục tiêu/KPI, cập nhật kết quả, thay đổi sau khoá, phản hồi sai lệch, năng lực khả dụng, vướng mắc,
 * đánh giá định kỳ (chu kỳ tháng 10 đã chốt có lịch sử phiên bản, chu kỳ tháng 11 đang chạy). Dữ liệu minh hoạ, không phải nhân sự thật.
 *
 * Kịch bản chính (M25): mục tiêu tháng 11 của Minh Anh đã khoá đầu kỳ; KPI1 mốc tiến độ 9/10 = 90% (trọng số 60),
 * KPI2 80.000/100.000 lượt tiếp cận = 80% (trọng số 40) → tổng 86%; tháng 10 tổng 80% → +6 điểm.
 * Các thành viên khác minh hoạ AC11: thiếu số liệu, KPI càng thấp càng tốt mục tiêu 0 chưa có quy tắc (null), mục tiêu 0 có quy tắc exact_zero_full.
 */
import { CYCLE, D, M, P, PER, T } from "../ids";
import { searchText, vn, type Row } from "../util";

export const extraOrder: string[] = [];

const G = (key: string, per: "2026_10" | "2026_11") => `goal_${key}_${per}`;
const R = (key: string, per: "2026_10" | "2026_11") => `rev_${key}_${per}`;

function file(id: string, owner: string, name: string, mime: string, size: number, ctxType: "goal" | "review", ctxId: string, at: string, preview: "pdf" | "none", text: string): Row {
  return {
    id, tenant_id: T, owner_member_id: M(owner), name, mime, size_bytes: size, checksum: null, storage_key: null, status: "ready", scan_result: "clean", blocked_reason: null,
    image_quality: null, width: null, height: null, duration_seconds: null, preview_kind: preview, preview_text: text, thumbnail_color: null,
    context_type: ctxType, context_id: ctxId, conversation_id: null, created_at: at, ready_at: at, revoked_at: null, search_text: searchText(name, text)
  };
}

function goal(key: string, per: "2026_10" | "2026_11", o: { title: string; description: string; status: "draft" | "locked" | "closed"; manager?: string; lockedAt?: string | null; version?: number; cap?: number | null }): Row {
  const periodStart = per === "2026_10" ? "2026-10-01" : "2026-11-01";
  return {
    id: G(key, per), tenant_id: T, period_id: per === "2026_10" ? PER.oct : PER.nov, owner_member_id: M(key), manager_member_id: M(o.manager ?? "nam"),
    title: o.title, description: o.description, status: o.status, overachieve_cap: o.cap ?? null,
    locked_at: o.lockedAt ?? (o.status === "draft" ? null : vn(periodStart, "10:00")), locked_by: o.status === "draft" ? null : M(o.manager ?? "nam"),
    created_at: vn(periodStart, "08:30"), updated_at: vn(per === "2026_10" ? "2026-10-31" : "2026-11-22", "17:00"), version: o.version ?? 2
  };
}

interface KpiSpec {
  id: string;
  title: string;
  description: string;
  direction: "higher_better" | "lower_better" | "binary" | "milestone";
  weight: number;
  unit?: string | null;
  target?: number | null;
  baseline?: number | null;
  actual?: number | null;
  mTotal?: number | null;
  mDone?: number | null;
  source?: "manual" | "tasks" | "integration" | "survey";
  cycle?: "weekly" | "monthly" | "quarterly";
  rule?: string | null;
  cap?: number | null;
  zero?: "exact_zero_full" | null;
  files?: string[];
  links?: { label: string; url: string }[];
  updatedBy?: string;
  updatedAt?: string;
  version?: number;
}

function kpi(goalId: string, pos: number, k: KpiSpec): Row {
  return {
    id: k.id, tenant_id: T, goal_id: goalId, title: k.title, description: k.description, direction: k.direction, weight: k.weight, unit: k.unit ?? null,
    target: k.target ?? null, baseline: k.baseline ?? null, actual: k.actual ?? null, milestones_total: k.mTotal ?? null, milestones_done: k.mDone ?? null,
    data_source: k.source ?? "manual", update_cycle: k.cycle ?? "monthly", rule_text: k.rule ?? null, cap: k.cap ?? null, zero_target_rule: k.zero ?? null,
    position: pos, evidence_file_ids: k.files ?? [], evidence_links: k.links ?? [], updated_by: k.updatedBy ?? null, updated_at: k.updatedAt ?? vn("2026-11-01", "10:00"), version: k.version ?? 1
  };
}

function upd(id: string, kpiId: string, by: string, at: string, o: { value?: number | null; mDone?: number | null; note: string; files?: string[]; status: "submitted" | "verified" | "disputed"; reviewer?: string; reviewedAt?: string; reviewNote?: string | null }): Row {
  return {
    id, tenant_id: T, kpi_id: kpiId, value: o.value ?? null, milestones_done: o.mDone ?? null, note: o.note, evidence_file_ids: o.files ?? [], status: o.status, updated_by: M(by), created_at: at,
    evidence_links: [], reviewed_by: o.reviewer ? M(o.reviewer) : null, reviewed_at: o.reviewedAt ?? null, review_note: o.reviewNote ?? null
  };
}

function review(key: string, per: "2026_10" | "2026_11", o: { manager?: string; stage: string; self?: Record<string, unknown> | null; mgr?: Record<string, unknown> | null; discussion?: Record<string, unknown> | null; plan?: unknown[]; feedback?: string | null; empConf?: string | null; mgrConf?: string | null; closedAt?: string | null; versionNo?: number; version?: number; appeal?: Record<string, unknown> | null; updatedAt?: string }): Row {
  return {
    id: R(key, per), tenant_id: T, cycle_id: per === "2026_10" ? CYCLE.oct : CYCLE.nov, member_id: M(key), manager_member_id: M(o.manager ?? "nam"), stage: o.stage,
    self_assessment: o.self ?? null, manager_assessment: o.mgr ?? null, discussion: o.discussion ?? null, development_plan: o.plan ?? [], employee_feedback: o.feedback ?? null,
    employee_confirmed_at: o.empConf ?? null, manager_confirmed_at: o.mgrConf ?? null, closed_at: o.closedAt ?? null, version_no: o.versionNo ?? 1,
    created_at: per === "2026_10" ? vn("2026-10-20") : vn("2026-11-18"), updated_at: o.updatedAt ?? (per === "2026_10" ? vn("2026-11-05", "16:00") : vn("2026-11-23", "11:00")), version: o.version ?? 1, appeal: o.appeal ?? null
  };
}

export function tables(_world: Record<string, Row[]>): Record<string, Row[]> {
  // ------------------------------------------------------------ Tệp bằng chứng
  const files: Row[] = [
    file("fil_g6_tet_plan", "minhanh", "Ke_hoach_chien_dich_Tet_2027.pdf", "application/pdf", 2_456_000, "goal", G("minhanh", "2026_11"), vn("2026-11-20", "16:10"), "pdf", "Kế hoạch chiến dịch Tết 2027: 10 mốc triển khai, KOL, lịch đăng và ngân sách truyền thông."),
    file("fil_g6_content_report", "minhanh", "Bao_cao_hieu_qua_noi_dung.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 1_120_000, "goal", G("minhanh", "2026_11"), vn("2026-11-22", "17:20"), "none", "Báo cáo hiệu quả nội dung tháng 11: lượt tiếp cận theo kênh Fanpage, TikTok, YouTube."),
    file("fil_g6_oct_outline", "minhanh", "De_cuong_chien_dich_Tet_2027_v1.pdf", "application/pdf", 1_380_000, "goal", G("minhanh", "2026_10"), vn("2026-10-28", "15:00"), "pdf", "Đề cương chiến dịch Tết 2027 bản 1."),
    file("fil_g6_khanhlinh_ads", "khanhlinh", "Bao_cao_quang_cao_T11.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 860_000, "goal", G("khanhlinh", "2026_11"), vn("2026-11-21", "10:00"), "none", "Báo cáo quảng cáo tháng 11: chi phí, khách tiềm năng, CPL."),
    file("fil_g6_review_campaign", "minhanh", "Bao_cao_chien_dich_Tet_2027.pdf", "application/pdf", 2_400_000, "review", R("minhanh", "2026_11"), vn("2026-11-21", "09:00"), "pdf", "Báo cáo kết quả triển khai chiến dịch Tết 2027 đến 20/11."),
    file("fil_g6_review_content", "minhanh", "Ket_qua_noi_dung_marketing.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 1_100_000, "review", R("minhanh", "2026_11"), vn("2026-11-21", "09:05"), "none", "Kết quả nội dung marketing tháng 11.")
  ];

  // ------------------------------------------------------------ Mục tiêu tháng 11
  const goals: Row[] = [
    goal("minhanh", "2026_11", { title: "Mục tiêu tháng 11/2026 · Nội dung và chiến dịch Tết", description: "Triển khai chiến dịch Tết 2027 đúng tiến độ và nâng hiệu quả nội dung trên các kênh sở hữu.", status: "locked", version: 2 }),
    goal("thuha", "2026_11", { title: "Mục tiêu tháng 11/2026 · Sản xuất nội dung", description: "Sản xuất nội dung chiến dịch Tết và đăng bài đúng lịch.", status: "locked" }),
    goal("khanhlinh", "2026_11", { title: "Mục tiêu tháng 11/2026 · Quảng cáo số", description: "Tối ưu chi phí quảng cáo và tuân thủ chính sách nền tảng.", status: "locked", cap: 1.2 }),
    goal("quocvu", "2026_11", { title: "Mục tiêu tháng 11/2026 · Thiết kế", description: "Hoàn thành bộ nhận diện chiến dịch Tết 2027.", status: "locked" }),
    goal("tuan", "2026_11", { title: "Mục tiêu tháng 11/2026 · Dựng video (nháp)", description: "Bản nháp đang thống nhất với quản lý, chưa khoá.", status: "draft", version: 1 }),
    goal("quynh", "2026_11", { title: "Mục tiêu tháng 11/2026 · Mạng xã hội", description: "Tăng trưởng người theo dõi trên các kênh mạng xã hội.", status: "locked", manager: "minhanh" }),
    // Tháng 10 (đã đóng) để so với kỳ trước
    goal("minhanh", "2026_10", { title: "Mục tiêu tháng 10/2026 · Chuẩn bị chiến dịch Tết", description: "Hoàn thiện đề cương chiến dịch Tết 2027 và duy trì lượt tiếp cận nội dung.", status: "closed" }),
    goal("thuha", "2026_10", { title: "Mục tiêu tháng 10/2026 · Sản xuất nội dung", description: "Xuất bản bài viết đúng lịch.", status: "closed" })
  ];

  const kpis: Row[] = [
    kpi(G("minhanh", "2026_11"), 1, { id: "kpi_minhanh_tet", title: "Triển khai chiến dịch Tết 2027", description: "Lập kế hoạch, triển khai và tối ưu chiến dịch truyền thông Tết 2027.", direction: "milestone", weight: 60, unit: "mốc", mTotal: 10, mDone: 9, source: "manual", cycle: "weekly", rule: "10 mốc đã thống nhất đầu kỳ (brief, key visual, KOL, lịch đăng, landing, TVC...). Mỗi mốc được quản lý xác nhận khi có bằng chứng.", files: ["fil_g6_tet_plan"], updatedBy: M("minhanh"), updatedAt: vn("2026-11-20", "16:15"), version: 3 }),
    kpi(G("minhanh", "2026_11"), 2, { id: "kpi_minhanh_content", title: "Tăng hiệu quả nội dung marketing", description: "Đạt ≥ 100.000 lượt tiếp cận tổng trên các kênh sở hữu của công ty.", direction: "higher_better", weight: 40, unit: "lượt tiếp cận", target: 100_000, baseline: 72_000, actual: 80_000, source: "manual", cycle: "weekly", rule: "Tổng lượt tiếp cận tự nhiên Fanpage + TikTok + YouTube theo báo cáo nền tảng, không gồm quảng cáo trả phí.", files: ["fil_g6_content_report"], updatedBy: M("minhanh"), updatedAt: vn("2026-11-22", "17:25"), version: 4 }),

    kpi(G("thuha", "2026_11"), 1, { id: "kpi_thuha_content", title: "Sản xuất nội dung chiến dịch Tết", description: "8 bộ nội dung (bài viết, kịch bản video) theo kế hoạch chiến dịch.", direction: "milestone", weight: 50, unit: "bộ nội dung", mTotal: 8, mDone: 6, rule: "Số bộ nội dung được duyệt / 8 bộ đã thống nhất.", updatedBy: M("thuha"), updatedAt: vn("2026-11-19", "15:00"), version: 2 }),
    kpi(G("thuha", "2026_11"), 2, { id: "kpi_thuha_schedule", title: "Tỷ lệ bài đăng đúng lịch", description: "Tỷ lệ bài đăng đúng ngày giờ trên lịch nội dung đã duyệt.", direction: "higher_better", weight: 50, unit: "%", target: 95, actual: null, source: "integration", rule: "Số bài đăng đúng lịch / số bài theo lịch, lấy từ công cụ lên lịch (chưa đồng bộ tháng 11)." }),

    kpi(G("khanhlinh", "2026_11"), 1, { id: "kpi_khanhlinh_cpl", title: "Chi phí mỗi khách tiềm năng (CPL)", description: "Giữ CPL trung bình tháng không vượt 80.000 đồng.", direction: "lower_better", weight: 50, unit: "đồng", target: 80_000, baseline: 95_000, actual: 72_000, source: "manual", rule: "Càng thấp càng tốt: mục tiêu / thực tế, tối đa theo trần vượt mục tiêu 120% đã duyệt đầu kỳ.", files: ["fil_g6_khanhlinh_ads"], updatedBy: M("khanhlinh"), updatedAt: vn("2026-11-21", "10:05"), version: 2 }),
    kpi(G("khanhlinh", "2026_11"), 2, { id: "kpi_khanhlinh_violations", title: "Số lỗi tuân thủ chính sách quảng cáo", description: "Không có quảng cáo bị từ chối vì vi phạm chính sách.", direction: "lower_better", weight: 20, unit: "lỗi", target: 0, actual: 0, zero: "exact_zero_full", rule: "Mục tiêu 0: đạt 100% khi thực tế bằng 0, ngược lại 0% (quy tắc duyệt đầu kỳ).", updatedBy: M("khanhlinh"), updatedAt: vn("2026-11-21", "10:05"), version: 2 }),
    kpi(G("khanhlinh", "2026_11"), 3, { id: "kpi_khanhlinh_leads", title: "Số khách tiềm năng từ quảng cáo", description: "Khách tiềm năng hợp lệ chuyển cho phòng Kinh doanh.", direction: "higher_better", weight: 30, unit: "khách", target: 400, actual: 352, source: "manual", updatedBy: M("khanhlinh"), updatedAt: vn("2026-11-21", "10:05"), version: 2 }),

    kpi(G("quocvu", "2026_11"), 1, { id: "kpi_quocvu_complaints", title: "Số phản hồi lỗi thiết kế từ khách hàng", description: "Càng thấp càng tốt; mục tiêu 0 nhưng chưa thống nhất quy tắc tính.", direction: "lower_better", weight: 30, unit: "phản hồi", target: 0, actual: 1, zero: null, rule: null, updatedBy: M("quocvu"), updatedAt: vn("2026-11-18", "11:00"), version: 2 }),
    kpi(G("quocvu", "2026_11"), 2, { id: "kpi_quocvu_kv", title: "Hoàn thành bộ key visual Tết 2027", description: "Bộ key visual được Giám đốc duyệt.", direction: "binary", weight: 70, unit: null, actual: 1, rule: "Nhị phân: đạt khi bộ key visual được duyệt.", updatedBy: M("quocvu"), updatedAt: vn("2026-11-18", "11:00"), version: 2 }),

    kpi(G("tuan", "2026_11"), 1, { id: "kpi_tuan_videos", title: "Số video ngắn hoàn thiện", description: "Video ngắn cho chiến dịch Tết.", direction: "higher_better", weight: 60, unit: "video", target: 12, actual: 7 }),
    kpi(G("tuan", "2026_11"), 2, { id: "kpi_tuan_revisions", title: "Số lần sửa trung bình mỗi video", description: "Càng thấp càng tốt.", direction: "lower_better", weight: 30, unit: "lần", target: 2, actual: 2.5 }),

    kpi(G("quynh", "2026_11"), 1, { id: "kpi_quynh_followers", title: "Người theo dõi mới trên mạng xã hội", description: "Tổng người theo dõi mới Fanpage + TikTok.", direction: "higher_better", weight: 100, unit: "người", target: 2_000, actual: 1_500, updatedBy: M("quynh"), updatedAt: vn("2026-11-20", "09:00"), version: 2 }),

    kpi(G("minhanh", "2026_10"), 1, { id: "kpi_minhanh_oct_outline", title: "Hoàn thiện đề cương chiến dịch Tết 2027", description: "10 hạng mục đề cương.", direction: "milestone", weight: 50, unit: "mốc", mTotal: 10, mDone: 8, files: ["fil_g6_oct_outline"], updatedBy: M("minhanh"), updatedAt: vn("2026-10-30", "16:00"), version: 3 }),
    kpi(G("minhanh", "2026_10"), 2, { id: "kpi_minhanh_oct_reach", title: "Lượt tiếp cận nội dung tháng 10", description: "Lượt tiếp cận tự nhiên trên các kênh sở hữu.", direction: "higher_better", weight: 50, unit: "lượt tiếp cận", target: 90_000, actual: 72_000, updatedBy: M("minhanh"), updatedAt: vn("2026-10-31", "17:00"), version: 3 }),
    kpi(G("thuha", "2026_10"), 1, { id: "kpi_thuha_oct_posts", title: "Bài viết xuất bản đúng lịch", description: "Số bài xuất bản đúng lịch trong tháng.", direction: "higher_better", weight: 100, unit: "bài", target: 40, actual: 38, updatedBy: M("thuha"), updatedAt: vn("2026-10-31", "17:00"), version: 2 })
  ];

  const kpi_updates: Row[] = [
    upd("kpu_minhanh_tet_1", "kpi_minhanh_tet", "minhanh", vn("2026-11-10", "17:00"), { mDone: 6, note: "Xong brief, key visual, danh sách KOL, kịch bản TVC, lịch đăng tuần 1-2, landing bản nháp.", status: "verified", reviewer: "nam", reviewedAt: vn("2026-11-11", "09:00") }),
    upd("kpu_minhanh_tet_2", "kpi_minhanh_tet", "minhanh", vn("2026-11-20", "16:15"), { mDone: 9, note: "Chốt KOL, lịch đăng đến 31/12 và bản landing chính thức. Còn mốc báo cáo tổng kết.", files: ["fil_g6_tet_plan"], status: "verified", reviewer: "nam", reviewedAt: vn("2026-11-21", "08:45") }),
    upd("kpu_minhanh_content_1", "kpi_minhanh_content", "minhanh", vn("2026-11-15", "17:00"), { value: 52_000, note: "Số liệu đến 15/11 từ báo cáo nền tảng.", status: "verified", reviewer: "nam", reviewedAt: vn("2026-11-16", "09:30") }),
    upd("kpu_minhanh_content_2", "kpi_minhanh_content", "minhanh", vn("2026-11-22", "17:25"), { value: 80_000, note: "Số liệu Fanpage + TikTok + YouTube đến 22/11, đã gồm phần TikTok bị trễ đồng bộ.", files: ["fil_g6_content_report"], status: "submitted" }),
    upd("kpu_thuha_content_1", "kpi_thuha_content", "thuha", vn("2026-11-19", "15:00"), { mDone: 6, note: "6/8 bộ nội dung đã được duyệt.", status: "verified", reviewer: "nam", reviewedAt: vn("2026-11-20", "09:00") }),
    upd("kpu_khanhlinh_cpl_1", "kpi_khanhlinh_cpl", "khanhlinh", vn("2026-11-21", "10:05"), { value: 72_000, note: "CPL trung bình 1-20/11.", files: ["fil_g6_khanhlinh_ads"], status: "submitted" }),
    upd("kpu_quocvu_kv_1", "kpi_quocvu_kv", "quocvu", vn("2026-11-18", "11:00"), { value: 1, note: "Bộ key visual đã được Giám đốc duyệt ngày 17/11.", status: "verified", reviewer: "nam", reviewedAt: vn("2026-11-18", "14:00") }),
    upd("kpu_quynh_followers_1", "kpi_quynh_followers", "quynh", vn("2026-11-20", "09:00"), { value: 1_500, note: "Số liệu đến 19/11.", status: "submitted" })
  ];

  // Mục tiêu đã khoá đổi đích phải có phiên bản và lý do
  const goal_changes: Row[] = [
    { id: "gch_minhanh_content_target", tenant_id: T, goal_id: G("minhanh", "2026_11"), kpi_id: "kpi_minhanh_content", field: "target", old_value: "120000", new_value: "100000", reason: "Ngân sách quảng cáo tháng 11 được duyệt lại thấp hơn kế hoạch (biên bản họp phòng 05/11), điều chỉnh đích lượt tiếp cận cho phù hợp.", changed_by: M("nam"), version_no: 2, created_at: vn("2026-11-05", "10:00") }
  ];

  const performance_feedback: Row[] = [
    { id: "pfb_minhanh_reach", tenant_id: T, member_id: M("minhanh"), object_type: "kpi", object_id: "kpi_minhanh_content", body: "Lượt tiếp cận TikTok ngày 20-22/11 chưa được tính do công cụ báo cáo trễ đồng bộ.", status: "resolved", response: "Đã đối chiếu số liệu TikTok và cập nhật vào báo cáo ngày 22/11.", responded_by: M("nam"), created_at: vn("2026-11-21", "11:00"), resolved_at: vn("2026-11-22", "18:00") },
    { id: "pfb_thuha_schedule", tenant_id: T, member_id: M("thuha"), object_type: "kpi", object_id: "kpi_thuha_schedule", body: "Công cụ lên lịch chưa xuất được số liệu tháng 11; đề nghị dùng bảng theo dõi thủ công làm nguồn dữ liệu.", status: "open", response: null, responded_by: null, created_at: vn("2026-11-23", "09:15"), resolved_at: null }
  ];

  // Năng lực khả dụng chỉ có cho một phần thành viên: người chưa có thì tải chỉ hiển thị số việc
  const capacity = (key: string, hours: number) => ({ tenant_id: T, member_id: M(key), period_id: PER.nov, hours, confirmed_by: M("nam"), confirmed_at: vn("2026-11-02", "09:00") });
  const member_capacity: Row[] = [capacity("minhanh", 140), capacity("thuha", 150), capacity("nam", 120), capacity("quocvu", 160)];

  const blockers: Row[] = [
    { id: "blk_design_resource", tenant_id: T, department_id: D("mkt"), title: "Chưa có tài nguyên thiết kế", description: "Thiếu bộ ảnh sản phẩm độ phân giải cao cho key visual và landing.", related_type: "project", related_id: P.tet, status: "in_progress", owner_member_id: M("thuha"), due_date: "2026-11-12", created_by: M("nam"), created_at: vn("2026-11-06", "10:00"), resolved_at: null, version: 2 },
    { id: "blk_pr_message", tenant_id: T, department_id: D("mkt"), title: "Chưa thống nhất thông điệp", description: "Chiến dịch PR: cần duyệt lại thông điệp với bộ phận Sản phẩm.", related_type: "project", related_id: P.mktQ4, status: "open", owner_member_id: M("minhanh"), due_date: "2026-11-14", created_by: M("nam"), created_at: vn("2026-11-09", "14:00"), resolved_at: null, version: 1 },
    { id: "blk_ads_access", tenant_id: T, department_id: D("mkt"), title: "Thiếu quyền truy cập tài khoản quảng cáo", description: "Tài khoản quảng cáo mới chưa cấp quyền cho nhóm Quảng cáo số.", related_type: null, related_id: null, status: "resolved", owner_member_id: M("khanhlinh"), due_date: "2026-11-05", created_by: M("khanhlinh"), created_at: vn("2026-11-02", "09:00"), resolved_at: vn("2026-11-04", "16:00"), version: 3 }
  ];

  // ------------------------------------------------------------ Đánh giá
  const sub = (d: string, h = "09:00") => vn(d, h);
  const minhanhNovSelf = {
    score_pct: 86,
    summary: "Hoàn thành tốt các mục tiêu đã đề ra, đặc biệt trong triển khai chiến dịch Tết 2027 và tối ưu nội dung.",
    strengths: ["Chủ động, có trách nhiệm với công việc.", "Khả năng phối hợp và làm việc nhóm tốt."],
    improvements: ["Nâng cao kỹ năng phân tích dữ liệu marketing.", "Chủ động đề xuất giải pháp sáng tạo cho chiến dịch."],
    evidence_file_ids: ["fil_g6_review_campaign", "fil_g6_review_content"],
    submitted_at: sub("2026-11-21", "09:10")
  };
  const minhanhNovMgr = {
    score_pct: 88,
    summary: "Minh Anh hoàn thành tốt mục tiêu, có nhiều đóng góp tích cực cho hoạt động marketing của đội nhóm.",
    strengths: ["Quản lý công việc hiệu quả, bám sát kế hoạch.", "Tư duy chủ động và tinh thần hợp tác cao."],
    improvements: ["Tiếp tục phát triển kỹ năng phân tích và đo lường hiệu quả.", "Tăng cường chia sẻ kinh nghiệm cho các thành viên khác."],
    evidence_file_ids: [],
    submitted_at: sub("2026-11-23", "10:30")
  };
  const minhanhOct = {
    self: { score_pct: 78, summary: "Hoàn thành đề cương chiến dịch Tết 8/10 hạng mục, lượt tiếp cận đạt 80% đích.", strengths: ["Bám sát tiến độ đề cương."], improvements: ["Cải thiện lượt tiếp cận tự nhiên."], evidence_file_ids: [], submitted_at: sub("2026-10-29") },
    mgr: { score_pct: 80, summary: "Kết quả đúng kỳ vọng tháng chuẩn bị chiến dịch.", strengths: ["Chủ động phối hợp với Thiết kế và Kinh doanh."], improvements: ["Đo lường nội dung theo tuần."], evidence_file_ids: [], submitted_at: sub("2026-10-31") },
    discussion: { notes: "Thống nhất ưu tiên đo lường nội dung theo tuần trong tháng 11.", held_at: sub("2026-11-02", "14:00"), recorded_by: M("nam") },
    plan: [{ text: "Thiết lập báo cáo lượt tiếp cận hằng tuần", due_date: "2026-11-15" }]
  };
  const snapshot = (r: { self: unknown; mgr: unknown; discussion: unknown; plan: unknown; feedback: string | null; empConf: string; mgrConf: string; closedAt: string }) => ({
    stage: "closed", self_assessment: r.self, manager_assessment: r.mgr, discussion: r.discussion, development_plan: r.plan, employee_feedback: r.feedback,
    employee_confirmed_at: r.empConf, manager_confirmed_at: r.mgrConf, closed_at: r.closedAt
  });
  const thuhaOctSelf = { score_pct: 92, summary: "Xuất bản 38/40 bài đúng lịch.", strengths: ["Đều đặn, đúng hạn."], improvements: ["Tăng chất lượng hình ảnh."], evidence_file_ids: [], submitted_at: sub("2026-10-29") };
  const thuhaOctMgrV1 = { score_pct: 90, summary: "Đạt kế hoạch xuất bản.", strengths: ["Kỷ luật lịch đăng."], improvements: ["Chủ động đề xuất chủ đề."], evidence_file_ids: [], submitted_at: sub("2026-10-31") };
  const thuhaOctMgrV2 = { ...thuhaOctMgrV1, score_pct: 95, summary: "Đạt kế hoạch xuất bản; bổ sung 2 bài xuất bản bù ngày 30/10 sau khi xem xét.", submitted_at: sub("2026-11-05", "10:00") };
  const thuhaOctDisc = { notes: "Trao đổi về chủ đề nội dung tháng 11.", held_at: sub("2026-11-02", "15:00"), recorded_by: M("nam") };

  const reviews: Row[] = [
    review("minhanh", "2026_11", { stage: "discussion", self: minhanhNovSelf, mgr: minhanhNovMgr, plan: [{ text: "Hoàn thành học phần Phân tích dữ liệu Marketing", due_date: "2026-12-31" }, { text: "Chia sẻ quy trình lên lịch nội dung cho nhóm", due_date: "2026-12-15" }], feedback: "Cảm ơn anh! Em sẽ tiếp tục cải thiện theo định hướng ạ.", version: 4, updatedAt: sub("2026-11-23", "11:00") }),
    review("thuha", "2026_11", { stage: "self_review", self: { score_pct: 80, summary: "Hoàn thành 6/8 bộ nội dung chiến dịch Tết; số liệu lịch đăng đang chờ đồng bộ.", strengths: ["Biên tập nhanh, đúng giọng thương hiệu."], improvements: [], evidence_file_ids: [], submitted_at: null }, version: 2 }),
    review("khanhlinh", "2026_11", { stage: "manager_review", self: { score_pct: 90, summary: "CPL thấp hơn mục tiêu, không có vi phạm chính sách, khách tiềm năng đạt 88%.", strengths: ["Tối ưu ngân sách tốt."], improvements: ["Tăng số khách tiềm năng chất lượng."], evidence_file_ids: [], submitted_at: sub("2026-11-22", "16:00") }, version: 2 }),
    review("quocvu", "2026_11", { stage: "self_review" }),
    review("tuan", "2026_11", { stage: "self_review" }),
    review("duclong", "2026_11", { stage: "self_review" }),
    review("hieu", "2026_11", { stage: "self_review" }),
    review("quynh", "2026_11", { manager: "minhanh", stage: "self_review" }),
    review("dt1", "2026_11", { manager: "lananh", stage: "confirmation", self: { score_pct: 85, summary: "Hoàn thành 3/4 học phần đào tạo AI.", strengths: ["Thiết kế học liệu rõ ràng."], improvements: ["Rút ngắn thời gian biên soạn."], evidence_file_ids: [], submitted_at: sub("2026-11-20") }, mgr: { score_pct: 84, summary: "Đúng kỳ vọng.", strengths: ["Chất lượng học liệu."], improvements: ["Phối hợp sớm với trợ giảng."], evidence_file_ids: [], submitted_at: sub("2026-11-21") }, discussion: { notes: "Thống nhất kế hoạch học phần 4.", held_at: sub("2026-11-22", "15:00"), recorded_by: M("lananh") }, version: 5 }),
    review("kd1", "2026_11", { manager: "quocanh", stage: "manager_review", self: { score_pct: 82, summary: "Đạt 82% chỉ tiêu tư vấn.", strengths: ["Chăm sóc khách đều đặn."], improvements: ["Tăng tỷ lệ chốt."], evidence_file_ids: [], submitted_at: sub("2026-11-21") }, version: 2 }),

    // Chu kỳ tháng 10 đã chốt: có bản đã chốt (review_versions) và một yêu cầu xem xét đã xử lý (giữ bản cũ)
    review("minhanh", "2026_10", { stage: "closed", self: minhanhOct.self, mgr: minhanhOct.mgr, discussion: minhanhOct.discussion, plan: minhanhOct.plan, empConf: sub("2026-11-03", "09:00"), mgrConf: sub("2026-11-03", "10:00"), closedAt: sub("2026-11-03", "10:00"), version: 6 }),
    review("thuha", "2026_10", { stage: "closed", self: thuhaOctSelf, mgr: thuhaOctMgrV2, discussion: thuhaOctDisc, empConf: sub("2026-11-05", "11:00"), mgrConf: sub("2026-11-05", "11:30"), closedAt: sub("2026-11-05", "11:30"), versionNo: 2, version: 9, appeal: { reason: "Đề nghị tính thêm 2 bài xuất bản bù ngày 30/10 do lỗi lịch hệ thống.", requested_at: sub("2026-11-04", "08:30"), requested_by: M("thuha"), resolved_at: sub("2026-11-05", "11:30"), resolution: "Đã đối chiếu, bổ sung 2 bài và điều chỉnh kết quả quản lý từ 90% lên 95%.", resolved_by: M("nam") } })
  ];

  const review_versions: Row[] = [
    { id: "rvv_minhanh_2026_10_v1", tenant_id: T, review_id: R("minhanh", "2026_10"), version_no: 1, snapshot: snapshot({ self: minhanhOct.self, mgr: minhanhOct.mgr, discussion: minhanhOct.discussion, plan: minhanhOct.plan, feedback: null, empConf: sub("2026-11-03", "09:00"), mgrConf: sub("2026-11-03", "10:00"), closedAt: sub("2026-11-03", "10:00") }), reason: "Chốt đánh giá", created_by: M("nam"), created_at: sub("2026-11-03", "10:00") },
    { id: "rvv_thuha_2026_10_v1", tenant_id: T, review_id: R("thuha", "2026_10"), version_no: 1, snapshot: snapshot({ self: thuhaOctSelf, mgr: thuhaOctMgrV1, discussion: thuhaOctDisc, plan: [], feedback: null, empConf: sub("2026-11-03", "09:30"), mgrConf: sub("2026-11-03", "10:30"), closedAt: sub("2026-11-03", "10:30") }), reason: "Chốt đánh giá", created_by: M("nam"), created_at: sub("2026-11-03", "10:30") },
    { id: "rvv_thuha_2026_10_v2", tenant_id: T, review_id: R("thuha", "2026_10"), version_no: 2, snapshot: snapshot({ self: thuhaOctSelf, mgr: thuhaOctMgrV2, discussion: thuhaOctDisc, plan: [], feedback: null, empConf: sub("2026-11-05", "11:00"), mgrConf: sub("2026-11-05", "11:30"), closedAt: sub("2026-11-05", "11:30") }), reason: "Chốt lại sau yêu cầu xem xét: đã đối chiếu, bổ sung 2 bài và điều chỉnh kết quả quản lý từ 90% lên 95%.", created_by: M("nam"), created_at: sub("2026-11-05", "11:30") }
  ];

  return { files, goals, kpis, kpi_updates, goal_changes, performance_feedback, member_capacity, blockers, reviews, review_versions };
}
