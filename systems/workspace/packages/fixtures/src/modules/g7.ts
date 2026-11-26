/**
 * Fixtures nhóm G7 (xem docs/DEV_GUIDE.md): tác tử AI, quy tắc tự động, lịch sử chạy AI (khớp hạn mức tháng ở world.ts),
 * hội thoại trợ lý mẫu, lời mời, hồ sơ nghỉ việc, truy cập điều tra, sao lưu, kiểm thử khôi phục, cảnh báo bảo mật,
 * nhật ký truy cập cho M32 và thiết bị đăng nhập (sessions) cho M40.
 * Toàn bộ là dữ liệu minh hoạ, không phải dữ liệu thật của doanh nghiệp hay người lao động nào.
 */
import { DOC, M, T, D } from "../ids";
import { rng, int, pick, sha, vn, type Row } from "../util";

export const extraOrder: string[] = ["sessions"];

/** Mã cố định của nhóm G7 (test và giao diện tham chiếu). */
export const G7 = {
  agents: {
    conversation: "agt_conversation",
    task: "agt_task",
    knowledge: "agt_knowledge",
    meeting: "agt_meeting",
    performance: "agt_performance",
    report: "agt_report",
    hr: "agt_hr",
    marketing: "agt_marketing",
    it: "agt_it"
  },
  rules: { todo: "rule_todo_task", overdue: "rule_overdue_24h", unread: "rule_unread_digest", minutes: "rule_meeting_minutes", weekly: "rule_weekly_report", kpi: "rule_kpi_reminder" },
  runningRun: "air_report_weekly_running",
  thread: "ast_minhanh_remote",
  invitation: "inv_thao_mkt",
  offboarding: "off_cuong",
  accessGrant: "agr_tvc_review",
  restoreTest: "rst_2026_10",
  alert: "sal_khanhlinh_login"
} as const;

const AT = "2026-11-01";

interface AgentSpec { key: keyof typeof G7.agents; name: string; description: string; enabled: boolean; level: "read" | "draft" | "execute_after_confirm"; tools: string[]; access: Record<string, unknown>; owner: string; budget: number | null; schedule?: string | null }

const AGENTS: AgentSpec[] = [
  { key: "conversation", name: "Trợ lý hội thoại", description: "Tóm tắt phần chưa đọc, quyết định và vấn đề còn mở; nháp việc từ tin nhắn trong chat.", enabled: true, level: "draft", tools: ["read_conversation_summary", "create_task_draft"], access: { audience: "company", departments: [], grants: [{ principal: "company", id: null, rights: ["use", "view_results"] }, { principal: "role", id: "it_admin", rights: ["configure", "edit", "stop"] }] }, owner: "huy", budget: 300_000 },
  { key: "task", name: "Trợ lý công việc", description: "Phát hiện yêu cầu có thể giao việc, gợi ý người làm, hạn và tiêu chí nghiệm thu (bản nháp).", enabled: true, level: "draft", tools: ["read_tasks", "create_task_draft"], access: { audience: "company", departments: [], grants: [{ principal: "company", id: null, rights: ["use", "view_results"] }, { principal: "role", id: "it_admin", rights: ["configure", "edit", "stop"] }] }, owner: "huy", budget: 100_000 },
  { key: "knowledge", name: "Trợ lý tri thức", description: "Trả lời từ tài liệu người hỏi được cấp quyền, nêu nguồn, phiên bản và xung đột giữa tài liệu.", enabled: true, level: "read", tools: ["read_documents"], access: { audience: "company", departments: [], grants: [{ principal: "company", id: null, rights: ["use", "view_results"] }, { principal: "role", id: "it_admin", rights: ["configure", "edit", "stop"] }] }, owner: "huy", budget: 250_000 },
  { key: "meeting", name: "Trợ lý cuộc họp", description: "Lập bản nháp biên bản từ transcript có phép; chủ trì duyệt trước khi phát hành hoặc giao việc.", enabled: true, level: "draft", tools: ["draft_minutes", "create_task_draft"], access: { audience: "company", departments: [], grants: [{ principal: "company", id: null, rights: ["use", "view_results"] }, { principal: "role", id: "it_admin", rights: ["configure", "edit", "stop"] }] }, owner: "huy", budget: 150_000 },
  { key: "performance", name: "Trợ lý hiệu suất", description: "Tổng hợp kết quả đã xác minh, nhắc thiếu bằng chứng và gợi ý hỗ trợ; không dùng số tin nhắn hay giờ online.", enabled: true, level: "read", tools: ["read_goals"], access: { audience: "company", departments: [], grants: [{ principal: "company", id: null, rights: ["use", "view_results"] }, { principal: "role", id: "it_admin", rights: ["configure", "edit", "stop"] }] }, owner: "huy", budget: 50_000 },
  { key: "report", name: "Tác tử báo cáo tuần", description: "Tự động tổng hợp tiến độ công việc của team và gửi báo cáo.", enabled: true, level: "draft", tools: ["read_tasks", "send_reminder"], access: { audience: "department", departments: [D("mkt")], grants: [{ principal: "department", id: D("mkt"), rights: ["use", "view_results"] }, { principal: "role", id: "it_admin", rights: ["configure", "edit", "stop"] }] }, owner: "nam", budget: 100_000, schedule: "Thứ Sáu 16:00" },
  { key: "hr", name: "Trợ lý HR", description: "Hỏi đáp chính sách nhân sự, quy trình và biểu mẫu từ tài liệu được cấp quyền.", enabled: true, level: "read", tools: ["read_documents"], access: { audience: "company", departments: [], grants: [{ principal: "company", id: null, rights: ["use", "view_results"] }, { principal: "department", id: D("ns"), rights: ["configure", "edit"] }, { principal: "role", id: "it_admin", rights: ["configure", "edit", "stop"] }] }, owner: "ngoclinh", budget: 80_000 },
  { key: "marketing", name: "Trợ lý Marketing", description: "Tóm tắt brief, gợi ý nội dung, lập kế hoạch truyền thông dạng bản nháp.", enabled: true, level: "draft", tools: ["read_documents", "read_conversation_summary", "create_task_draft"], access: { audience: "department", departments: [D("mkt")], grants: [{ principal: "department", id: D("mkt"), rights: ["use", "view_results"] }, { principal: "role", id: "it_admin", rights: ["configure", "edit", "stop"] }] }, owner: "nam", budget: 120_000 },
  { key: "it", name: "Tác tử xử lý yêu cầu IT", description: "Phân loại và tạo ticket hỗ trợ kỹ thuật từ yêu cầu của nhân viên.", enabled: false, level: "draft", tools: ["create_task_draft"], access: { audience: "company", departments: [], grants: [{ principal: "department", id: D("cn"), rights: ["use", "view_results", "configure"] }, { principal: "role", id: "it_admin", rights: ["configure", "edit", "stop"] }] }, owner: "huy", budget: 50_000 }
];

const RUN_KIND: Record<string, { kind: string; titles: string[]; who: string[]; weight: number }> = {
  conversation: { kind: "conversation.summarize", titles: ["Tóm tắt tin chưa đọc nhóm Marketing", "Tóm tắt luồng Kế hoạch chiến dịch Tết 2027", "Nháp việc từ tin nhắn", "Tóm tắt tin chưa đọc nhóm Dự án ABS"], who: ["minhanh", "nam", "thuha", "khanhlinh"], weight: 5 },
  knowledge: { kind: "assistant.ask", titles: ["Hỏi trợ lý tri thức: làm việc từ xa", "Hỏi trợ lý tri thức: quy định nghỉ phép", "Hỏi trợ lý tri thức: chính sách OT", "Hỏi trợ lý tri thức: quy chế bảo mật"], who: ["minhanh", "khanhlinh", "thuha", "quocvu", "dt1"], weight: 7 },
  meeting: { kind: "meeting.minutes", titles: ["Nháp biên bản họp chiến dịch Tết 2027", "Nháp biên bản họp giao ban Marketing", "Nháp biên bản họp Đào tạo AI"], who: ["nam", "lananh"], weight: 14 },
  task: { kind: "task.draft", titles: ["Gợi ý hạn và tiêu chí việc", "Trích việc từ tin nhắn"], who: ["nam", "minhanh", "quocanh"], weight: 4 },
  report: { kind: "report.weekly", titles: ["Tổng hợp báo cáo tuần - Team Marketing"], who: ["nam"], weight: 10 },
  hr: { kind: "hr.ask", titles: ["Tra cứu quy trình nghỉ phép", "Tra cứu biểu mẫu đánh giá tháng"], who: ["ngoclinh", "maiphuong"], weight: 6 },
  marketing: { kind: "marketing.brief", titles: ["Tóm tắt brief chiến dịch Tết 2027", "Gợi ý lịch nội dung tuần 48"], who: ["nam", "minhanh", "quocvu"], weight: 9 }
};

/** Lượt chạy một tháng: phân bổ theo tác tử, tổng chi phí khớp đúng total (VND). */
function monthRuns(month: "2026-10" | "2026-11", counts: Record<string, number>, total: number, seed: number): Row[] {
  const r = rng(seed);
  const order: string[] = [];
  for (const [k, n] of Object.entries(counts)) for (let i = 0; i < n; i++) order.push(k);
  // xen kẽ tất định theo seed
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const lastDay = month === "2026-11" ? 23 : 31;
  const raw = order.map((k) => RUN_KIND[k].weight * (0.6 + r() * 0.8));
  const sumRaw = raw.reduce((a, b) => a + b, 0);
  const costs = raw.map((x) => Math.max(500, Math.round((x / sumRaw) * total / 100) * 100));
  const diff = total - costs.reduce((a, b) => a + b, 0);
  costs[costs.length - 1] += diff;
  return order.map((k, i) => {
    const spec = RUN_KIND[k];
    const day = String(1 + Math.floor((i * lastDay) / order.length)).padStart(2, "0");
    const hh = String(int(r, 8, 17)).padStart(2, "0");
    const mm = String(int(r, 0, 59)).padStart(2, "0");
    const started = vn(`${month}-${day}`, `${hh}:${mm}`);
    const duration = int(r, 900, 6500);
    const status = i % 19 === 7 ? "failed" : i % 23 === 11 ? "cancelled" : "succeeded";
    const who = pick(r, spec.who);
    const cost = costs[i];
    const id = `air_${month.replace("-", "")}_${String(i + 1).padStart(3, "0")}`;
    return {
      id, tenant_id: T, agent_id: G7.agents[k as keyof typeof G7.agents], rule_id: null, kind: spec.kind, title: pick(r, spec.titles), delegated_by: M(who), actor: `agent:${k}`,
      scope: { member_id: M(who) }, input_redacted: { chars: Math.round((cost / 30) * 4000), note: "Đầu vào đã giảm dữ liệu" },
      output: status === "succeeded" ? { status: "complete", note: "Kết quả đã trả cho người yêu cầu" } : null,
      tool_calls: [{ tool: spec.kind, at: started, result: status === "succeeded" ? "ok" : status }],
      status, progress: status === "succeeded" ? 100 : status === "failed" ? 40 : 20, error: status === "failed" ? "Hết thời gian chờ nguồn dữ liệu (thử lại được)" : status === "cancelled" ? "Người dùng dừng tác vụ" : null,
      idempotency_key: null, started_at: started, finished_at: new Date(Date.parse(started) + duration).toISOString(), duration_ms: duration, cost_vnd: cost, tokens: Math.round((cost / 30) * 1000), timeout_seconds: 120,
      cancelled_by: status === "cancelled" ? M(who) : null, created_at: started, version: 1
    };
  });
}

export function tables(world: Record<string, Row[]>): Record<string, Row[]> {
  const created = vn(AT);
  // ---------------------------------------------------------------- Tác tử AI
  const ai_agents: Row[] = AGENTS.map((a) => ({
    id: G7.agents[a.key], tenant_id: T, key: a.key, name: a.name, description: a.description, kind: a.key, enabled: a.enabled, action_level: a.level, tools: a.tools, access: a.access,
    owner_member_id: M(a.owner), monthly_budget_vnd: a.budget, schedule: a.schedule ?? null, created_at: vn("2026-09-15"), updated_at: created, version: 1
  }));

  // ---------------------------------------------------------------- Quy tắc tự động
  const ai_rules: Row[] = [
    { id: G7.rules.todo, name: "Tạo công việc từ tin nhắn có gắn \"#todo\"", description: "Tin nhắn có #todo trong nhóm Marketing và Dự án Tết 2027 thành công việc NHÁP của chủ quy tắc; người dùng kiểm tra rồi mới giao.", trigger: "message_tag", config: { tag: "#todo", conversation_ids: ["cv_marketing", "cv_tet2027"] }, action: "create_task_draft", scope: "team", owner: "nam", agent: "task", enabled: true, runs: 9, last: vn("2026-11-23", "16:20") },
    { id: G7.rules.overdue, name: "Nhắc nhở công việc quá hạn sau 24 giờ", description: "Việc quá hạn hơn 24 giờ của team Marketing: nhắc người làm một lần, có giờ yên lặng và chống gửi lặp.", trigger: "task_overdue", config: { hours: 24 }, action: "remind_owner", scope: "team", owner: "nam", agent: "task", enabled: true, runs: 14, last: vn("2026-11-24", "08:00") },
    { id: G7.rules.unread, name: "Tóm tắt tin chưa đọc lúc 08:00", description: "Gửi bản tóm tắt tin chưa đọc của các nhóm cho chính người dùng mỗi sáng.", trigger: "schedule", config: { weekday: null, time: "08:00" }, action: "summarize_unread", scope: "personal", owner: "minhanh", agent: "conversation", enabled: false, runs: 0, last: null },
    { id: G7.rules.minutes, name: "Lập bản nháp biên bản sau cuộc họp", description: "Khi cuộc họp có transcript kết thúc, tạo bản nháp biên bản cho chủ trì duyệt.", trigger: "meeting_ended", config: {}, action: "draft_minutes", scope: "team", owner: "nam", agent: "meeting", enabled: false, runs: 0, last: null },
    { id: G7.rules.weekly, name: "Báo cáo tuần của team vào thứ Sáu 16:00", description: "Tác tử báo cáo tuần tổng hợp tiến độ việc của team Marketing.", trigger: "schedule", config: { weekday: 5, time: "16:00", department_id: D("mkt") }, action: "weekly_report", scope: "team", owner: "nam", agent: "report", enabled: false, runs: 0, last: null },
    { id: G7.rules.kpi, name: "Nhắc cập nhật KPI cuối tháng", description: "Nhắc cá nhân cập nhật kết quả KPI trước ngày 28 hằng tháng.", trigger: "schedule", config: { day_of_month: 28, time: "09:00" }, action: "remind_owner", scope: "personal", owner: "minhanh", agent: "performance", enabled: false, runs: 0, last: null }
  ].map((x) => ({ id: x.id, tenant_id: T, name: x.name, description: x.description, trigger: x.trigger, config: x.config, action: x.action, scope: x.scope, owner_member_id: M(x.owner), agent_id: G7.agents[x.agent as keyof typeof G7.agents], enabled: x.enabled, last_run_at: x.last, run_count: x.runs, created_at: vn("2026-10-05"), updated_at: created, version: 1 }));

  // ---------------------------------------------------------------- Lịch sử chạy (tổng chi phí tháng 11 = 320.000 đ, tháng 10 = 268.000 đ)
  const nov = monthRuns("2026-11", { conversation: 14, knowledge: 10, meeting: 6, task: 6, report: 4, hr: 4, marketing: 3 }, 320_000, 1107);
  const oct = monthRuns("2026-10", { conversation: 12, knowledge: 8, meeting: 5, task: 5, report: 4, hr: 4, marketing: 2 }, 268_000, 1007);
  const running: Row = {
    id: G7.runningRun, tenant_id: T, agent_id: G7.agents.report, rule_id: null, kind: "report.weekly", title: "Tổng hợp báo cáo tuần - Team Marketing", delegated_by: M("nam"), actor: "agent:report",
    scope: { department_id: D("mkt"), week_start: "2026-11-23", week_end: "2026-11-29" }, input_redacted: { department_id: D("mkt"), task_count: 12, note: "Đang thu thập dữ liệu từ 12 công việc" }, output: null,
    tool_calls: [{ tool: "read_tasks", at: vn("2026-11-24", "09:12"), result: "ok" }], status: "running", progress: 65, error: null, idempotency_key: null, started_at: vn("2026-11-24", "09:12"), finished_at: null, duration_ms: null,
    cost_vnd: 0, tokens: 0, timeout_seconds: 600, cancelled_by: null, created_at: vn("2026-11-24", "09:12"), version: 1
  };
  const ai_runs: Row[] = [...oct, ...nov, running];

  // ---------------------------------------------------------------- Hội thoại trợ lý mẫu (Minh Anh hỏi về làm việc từ xa)
  const docs = (world.documents ?? []) as Row[];
  const docTitle = (id: string, fallback: string) => {
    const d = docs.find((x) => x.id === id);
    return d ? `${d.title}${d.code ? ` (${d.code})` : ""}` : fallback;
  };
  const docVersion = (id: string) => {
    const d = docs.find((x) => x.id === id);
    return d ? `v${d.current_version_no ?? 1}` : null;
  };
  const askAt = vn("2026-11-24", "09:10");
  const output = {
    schema_version: "1.0", status: "complete",
    summary: [
      { text: "Số ngày: tối đa 2 ngày mỗi tuần.", source_ids: [DOC.remotePolicy] },
      { text: "Điều kiện: hoàn thành kế hoạch công việc, được quản lý trực tiếp phê duyệt.", source_ids: [DOC.remotePolicy] },
      { text: "Cách đăng ký: gửi yêu cầu trên TAKI WORKSPACE, mục Công việc, Đề nghị làm việc từ xa, trước ít nhất 01 ngày làm việc.", source_ids: [DOC.remoteGuide] }
    ],
    decisions: [], open_issues: [], conflicts: [],
    proposals: [
      { kind: "request_draft", title: "Soạn đề nghị làm việc từ xa tuần 30/11 - 04/12/2026 theo đúng mẫu công ty", assignee_member_id: null, assignee_label: "Người duyệt: quản lý trực tiếp", due_at: null, due_reason: "Đăng ký trước ít nhất 01 ngày làm việc theo hướng dẫn", criteria: ["Ghi rõ ngày làm việc từ xa trong tuần", "Đính kèm kế hoạch công việc của tuần"], needs_confirmation: ["Ngày làm việc từ xa", "Người duyệt"], source_ids: [DOC.remotePolicy, DOC.remoteGuide] }
    ],
    sources: [
      { kind: "document", id: DOC.remotePolicy, label: docTitle(DOC.remotePolicy, "Quy chế làm việc linh hoạt"), locator: null, version: docVersion(DOC.remotePolicy), link: `/documents/${DOC.remotePolicy}` },
      { kind: "document", id: DOC.remoteGuide, label: docTitle(DOC.remoteGuide, "Hướng dẫn đăng ký làm việc từ xa"), locator: null, version: docVersion(DOC.remoteGuide), link: `/documents/${DOC.remoteGuide}` }
    ],
    limits: ["Câu trả lời trích từ tài liệu bạn có quyền xem; hãy mở nguồn để đọc đầy đủ trước khi áp dụng"],
    flags: []
  };
  const assistant_threads: Row[] = [{ id: G7.thread, tenant_id: T, member_id: M("minhanh"), title: "Chính sách làm việc từ xa", created_at: askAt, updated_at: vn("2026-11-24", "09:10") }];
  const assistant_messages: Row[] = [
    { id: "asm_minhanh_remote_q", tenant_id: T, thread_id: G7.thread, role: "user", body: "Chính sách làm việc từ xa của công ty quy định như thế nào? Tôi cần biết số ngày, điều kiện và cách đăng ký.", output: null, run_id: null, created_at: askAt },
    { id: "asm_minhanh_remote_a", tenant_id: T, thread_id: G7.thread, role: "assistant", body: output.summary.map((s) => s.text).join("\n"), output, run_id: nov.find((x) => x.kind === "assistant.ask")?.id ?? null, created_at: vn("2026-11-24", "09:10") }
  ];

  // ---------------------------------------------------------------- Lời mời đang chờ
  const invitations: Row[] = [
    { id: G7.invitation, tenant_id: T, email: "phuongthu@taki.demo", full_name: "Đỗ Phương Thu", roles: ["employee"], kind: "employee", department_id: D("mkt"), title: "Chuyên viên Nội dung", conversation_ids: ["cv_marketing"], guest_expires_at: null, token_hash: sha("inv_thao_mkt_token"), status: "pending", invited_by: M("huy"), expires_at: vn("2026-11-28", "17:00"), created_at: vn("2026-11-21", "17:00") }
  ];

  // ---------------------------------------------------------------- Hồ sơ nghỉ việc đã hoàn tất (Phạm Văn Cường)
  const offAt = vn("2026-10-31", "17:30");
  const offboarding_cases: Row[] = [
    {
      id: G7.offboarding, tenant_id: T, member_id: "mem_cuong", initiated_by: M("ngoclinh"), effective_at: offAt, reason: "Nghỉ việc theo nguyện vọng cá nhân", default_handover_member_id: M("quocanh"), status: "completed",
      steps: [
        { key: "lock_account", label: "Khoá tài khoản và thu hồi phiên đăng nhập", status: "done", count: 2, at: offAt },
        { key: "scheduled_messages", label: "Dừng tin hẹn giờ", status: "done", count: 1, at: offAt },
        { key: "automation", label: "Tắt quy tắc tự động của người nghỉ", status: "done", count: 0, at: offAt },
        { key: "handover", label: "Lập danh sách bàn giao", status: "done", count: 3, at: offAt },
        { key: "keep_history", label: "Giữ lịch sử tin nhắn, công việc, tài liệu theo chính sách lưu trữ", status: "done", count: null, at: offAt }
      ],
      created_at: vn("2026-10-30", "10:00"), completed_at: vn("2026-11-02", "11:00"), version: 3
    }
  ];
  const handover_items: Row[] = [
    { id: "hov_cuong_task", tenant_id: T, case_id: G7.offboarding, object_type: "task", object_id: "task_g7_cuong_agency_hp", title: "Chăm sóc khách hàng đại lý Hải Phòng", to_member_id: M("kd1"), status: "transferred", done_at: vn("2026-11-01", "09:00"), role: "assignee", note: "Đã bàn giao kèm danh sách liên hệ", done_by: M("ngoclinh") },
    { id: "hov_cuong_doc", tenant_id: T, case_id: G7.offboarding, object_type: "document", object_id: "doc_g7_cuong_leads_q4", title: "Danh sách khách hàng tiềm năng Q4", to_member_id: M("quocanh"), status: "transferred", done_at: vn("2026-11-01", "09:05"), role: "owner", note: null, done_by: M("ngoclinh") },
    { id: "hov_cuong_sched", tenant_id: T, case_id: G7.offboarding, object_type: "scheduled_message", object_id: "sch_g7_cuong_weekly", title: "Tin hẹn giờ: Nhắc lịch tư vấn hằng tuần", to_member_id: null, status: "stopped", done_at: offAt, role: "sender", note: "Dừng tự động khi khoá tài khoản", done_by: M("ngoclinh") }
  ];

  // ---------------------------------------------------------------- Truy cập điều tra đang chờ duyệt
  const access_grants: Row[] = [
    { id: G7.accessGrant, tenant_id: T, requester_member_id: M("ngoclinh"), subject_member_id: null, scope: "conversation", target_ids: ["cv_tvc_tet"], reason: "Rà soát theo phản ánh của đối tác về tệp TVC bị chia sẻ nhầm ra ngoài nhóm (hồ sơ NS-2026-014).", starts_at: vn("2026-11-23", "15:00"), expires_at: vn("2026-11-25", "15:00"), status: "requested", approved_by: null, approved_at: null, created_at: vn("2026-11-23", "15:00"), version: 1, duration_hours: 48, decided_by: null, decision_reason: null, revoked_by: null, revoked_at: null }
  ];

  // ---------------------------------------------------------------- Sao lưu hằng ngày 02:00 (14 ngày gần nhất) + kiểm thử khôi phục tháng trước
  const backups: Row[] = [];
  for (let i = 13; i >= 0; i--) {
    const day = new Date(Date.parse("2026-11-24T00:00:00Z") - i * 86_400_000).toISOString().slice(0, 10);
    const start = vn(day, "02:00");
    const rows = { members: 49, conversations: 13, messages: 400 + (13 - i) * 18, tasks: 60 + (13 - i), documents: 20, files: 40 + (13 - i) * 2, audit_events: 300 + (13 - i) * 25 };
    backups.push({ id: `bkp_${day.replace(/-/g, "")}`, tenant_id: T, kind: "scheduled", status: "succeeded", started_at: start, finished_at: new Date(Date.parse(start) + (6 + (i % 3)) * 60_000).toISOString(), size_bytes: 180_000_000 + (13 - i) * 2_400_000, checksum: sha(`backup-${day}`), location: `demo://backups/${T}/${day}`, row_counts: rows });
  }
  const restore_tests: Row[] = [
    {
      id: G7.restoreTest, tenant_id: T, backup_id: null, status: "succeeded", started_at: vn("2026-10-20", "02:30"), finished_at: vn("2026-10-20", "03:08"), rpo_minutes: 30, rto_minutes: 38, duration_ms: 38 * 60_000, run_by: M("huy"),
      note: "Diễn tập định kỳ tháng 10 trên môi trường tách biệt",
      checks: [
        { key: "row_counts", label: "Số dòng từng bảng khớp bản sao lưu", ok: true },
        { key: "rls", label: "Phân tách doanh nghiệp (RLS) còn hiệu lực sau khôi phục", ok: true },
        { key: "roles", label: "Vai trò và quyền thành viên được khôi phục", ok: true },
        { key: "rpo_target", label: "RPO trong mục tiêu 24 giờ", ok: true },
        { key: "rto_target", label: "RTO trong mục tiêu 4 giờ", ok: true }
      ]
    }
  ];
  const security_alerts: Row[] = [
    { id: G7.alert, tenant_id: T, kind: "anomalous_login", member_id: M("khanhlinh"), detail: "Đăng nhập từ thiết bị và địa điểm mới (TP.HCM) lúc 23:40; đã yêu cầu xác thực bổ sung.", severity: "medium", status: "resolved", created_at: vn("2026-11-18", "23:40"), resolved_at: vn("2026-11-19", "08:45"), resolved_by: M("huy"), resolution_note: "Nhân viên xác nhận đi công tác TP.HCM" }
  ];

  // ---------------------------------------------------------------- Nhật ký truy cập gần đây (M32)
  const audit = (id: string, at: string, actor: string, actorName: string, action: string, objectType: string, objectId: string, summary: string, device: string, ip: string, reason: string | null = null): Row => ({
    id, tenant_id: T, legal_entity_id: null, actor_id: actor, actor_name: actorName, actor_type: "user", action, object_type: objectType, object_id: objectId, summary, reason, before_redacted: null, after_redacted: { device, ip }, outcome: "allowed", trace_id: `trc_g7_${id}`, occurred_at: at
  });
  const audit_events: Row[] = [
    audit("aud_g7_001", vn("2026-11-24", "08:24"), M("minhanh"), "Nguyễn Minh Anh", "session.created", "session", "ses_g7_minhanh_mac", "Đăng nhập (Chrome · macOS)", "Chrome · macOS", "118.69.12.34"),
    audit("aud_g7_002", vn("2026-11-24", "08:40"), M("nam"), "Nguyễn Hoàng Nam", "notification.prefs_updated", "member", M("nam"), "Cập nhật cài đặt thông báo cá nhân", "Chrome · Windows", "118.69.12.34"),
    audit("aud_g7_003", vn("2026-11-23", "16:15"), M("thuha"), "Trần Thu Hà", "report.exported", "report", "rpt_access_2026_11", "Xuất báo cáo truy cập tài liệu tháng 11", "Edge · Windows", "14.231.120.18"),
    audit("aud_g7_004", vn("2026-11-23", "21:07"), M("minhanh"), "Nguyễn Minh Anh", "file.downloaded", "file", "fil_g7_bao_cao_tet_2025", "Tải tệp Báo cáo Tết 2025", "Chrome · macOS", "118.69.12.34"),
    audit("aud_g7_005", vn("2026-11-23", "20:14"), M("khoa"), "Nguyễn Anh Khoa", "session.created", "session", "ses_g7_khoa", "Đăng nhập (tài khoản khách)", "Chrome · Windows", "27.72.13.90"),
    audit("aud_g7_006", vn("2026-11-20", "10:05"), M("huy"), "Nguyễn Quang Huy", "security.settings_changed", "tenant", T, "Bật chặn đăng nhập bất thường", "Firefox · Linux", "10.0.4.21", "Áp dụng chính sách bảo mật quý IV"),
    audit("aud_g7_007", vn("2026-11-21", "17:00"), M("huy"), "Nguyễn Quang Huy", "invitation.created", "invitation", G7.invitation, "Mời Đỗ Phương Thu (Marketing, Nhân viên)", "Firefox · Linux", "10.0.4.21"),
    audit("aud_g7_008", vn("2026-10-31", "17:30"), M("ngoclinh"), "Lê Ngọc Linh", "member.offboarded", "member", "mem_cuong", "Nghỉ việc: Phạm Văn Cường; khoá phiên, dừng tin hẹn giờ, lập bàn giao", "Chrome · Windows", "118.69.12.40", "Nghỉ việc theo nguyện vọng cá nhân"),
    audit("aud_g7_009", vn("2026-11-23", "15:00"), M("ngoclinh"), "Lê Ngọc Linh", "access_grant.requested", "access_grant", G7.accessGrant, "Yêu cầu truy cập điều tra 1 hội thoại trong 48 giờ", "Chrome · Windows", "118.69.12.40", "Rà soát theo phản ánh của đối tác")
  ];

  // ---------------------------------------------------------------- Thiết bị đã đăng nhập (M40): còn hạn sau mốc demo
  const ses = (id: string, user: string, device: string, platform: string, ua: string, ip: string, created: string, lastSeen: string): Row => ({
    id, user_id: user, tenant_id: T, mfa_verified_at: null, device_label: device, user_agent: ua, ip, platform, remember: true, created_at: created, last_seen_at: lastSeen, expires_at: vn("2026-12-08", "09:00"), revoked_at: null, revoked_reason: null
  });
  const sessions: Row[] = [
    ses("ses_g7_minhanh_iphone", "usr_minhanh", "Safari · iOS (iPhone)", "iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/605.1", "113.185.40.12", vn("2026-11-18", "07:50"), vn("2026-11-24", "07:45")),
    ses("ses_g7_minhanh_mac", "usr_minhanh", "Chrome · macOS (MacBook)", "macOS", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) Chrome/131.0", "118.69.12.34", vn("2026-11-24", "08:24"), vn("2026-11-24", "09:05")),
    ses("ses_g7_nam_win", "usr_nam", "Chrome · Windows (PC văn phòng)", "Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0", "118.69.12.34", vn("2026-11-24", "08:10"), vn("2026-11-24", "09:20")),
    ses("ses_g7_nam_android", "usr_nam", "Chrome · Android", "Android", "Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile", "113.185.41.77", vn("2026-11-20", "19:30"), vn("2026-11-23", "21:10"))
  ];

  return { ai_agents, ai_rules, ai_runs, assistant_threads, assistant_messages, invitations, offboarding_cases, handover_items, access_grants, backups, restore_tests, security_alerts, audit_events, sessions };
}
