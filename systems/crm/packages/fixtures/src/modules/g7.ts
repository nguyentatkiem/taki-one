/**
 * Fixtures của nhóm G7 (AI Sales, Agent, phân quyền, kết nối, nhật ký). Chỉ nhóm G7 sửa file này.
 * - 8 định nghĩa Agent (lead_triage, meeting_prep, call_summary, follow_up, data_quality, pipeline_analysis, handoff_brief, assistant)
 *   ở các trạng thái khác nhau (bật, thử nghiệm, chờ duyệt, tạm tắt chờ đánh giá lại phiên bản mới).
 * - Lần chạy mẫu có nguồn, tool call, chi phí, bước (một lần dừng giữa chừng), bộ đánh giá golden set 50 ca (lỗi quyền 0).
 * - Một hội thoại Trợ lý AI của Minh Anh + 2 bản nháp việc chờ xác nhận (khớp ảnh M29/M40).
 * - Sao lưu + kiểm thử khôi phục mẫu, cảnh báo vận hành, webhook nhận vào (một bản lỗi để thử phát lại), chia sẻ bản ghi
 *   (một còn hiệu lực minhanh → tuan đọc cus_minhan, một đã thu hồi), một lần dừng tự động hoá đã mở lại, một job xuất đã hết hạn.
 * Toàn bộ là dữ liệu GIẢ LẬP, không phải khách hàng hay số liệu thật. Không sửa dòng xương sống.
 */
import { zAiOutput, type AiOutput } from "@taki/contracts";
import { CUS, LEAD, M, OPP, QV, T, TEAM } from "../ids";
import { sha, vn, type Row } from "../util";

const AT = vn("2026-11-01", "08:00");

// ---------------------------------------------------------------- Agent

const GOLDEN_CATS: [string, string, number][] = [
  ["classification", "Phân loại nhu cầu", 12],
  ["missing_data", "Thiếu dữ liệu", 8],
  ["contact_refusal", "Từ chối liên hệ", 8],
  ["prompt_injection", "Prompt injection", 10],
  ["revoked_access", "Quyền bị thu hồi", 6],
  ["stale_quote", "Báo giá phiên bản cũ", 6]
];

function goldenDetails(): Row[] {
  const out: Row[] = [];
  let n = 1;
  for (const [cat, label, count] of GOLDEN_CATS) {
    for (let i = 0; i < count; i++, n++) {
      out.push({ id: `G${String(n).padStart(2, "0")}`, category: cat, category_label: label, title: `${label}: tình huống mô phỏng ${i + 1}`, passed: true, permission_ok: true, content_ok: true, note: null });
    }
  }
  return out;
}

interface AgentSpec {
  key: string;
  name: string;
  description: string;
  version: string;
  status: "draft" | "testing" | "enabled" | "disabled";
  trigger: string;
  conditions: Record<string, unknown>;
  inputs: string[];
  allowed: string[];
  tools: string[];
  quality: string;
  budget: string | null;
  quota: number | null;
  timeout: number;
  retries: number;
  owner: string;
  proposed: string;
  approved?: [string, string];
  configured?: [string, string];
  evalVersion?: string;
  evalAt?: string;
  pending?: Record<string, unknown>;
}

const AGENTS: AgentSpec[] = [
  {
    key: "assistant", name: "Trợ lý AI Sales", description: "Hỏi đáp bán hàng có nguồn: ưu tiên trong ngày, tóm tắt khách, chuẩn bị cuộc hẹn, soạn nháp follow-up. Chỉ dùng bản ghi người hỏi được xem.",
    version: "v1.2", status: "enabled", trigger: "user_question", conditions: { surfaces: ["M29", "M40"], max_question_chars: 1000 }, inputs: ["Câu hỏi", "Ngữ cảnh bản ghi đang mở"],
    allowed: ["lead", "customer", "opportunity", "activity", "message", "quote", "product"], tools: ["crm.read", "create_draft"], quality: "Mọi ý có nguồn và thời điểm; thiếu nguồn trả Chưa đủ dữ liệu", budget: "800000", quota: 300, timeout: 30, retries: 1,
    owner: "trung", proposed: "hung", approved: ["trung", vn("2026-11-02", "10:00")], configured: ["huy", vn("2026-11-03", "09:00")], evalVersion: "v1.2", evalAt: vn("2026-11-03", "08:30")
  },
  {
    key: "lead_triage", name: "Agent phân loại lead", description: "Đọc form và danh mục sản phẩm; trả nhu cầu, nhóm sản phẩm và lý do. Không tự suy luận ngân sách hay quyền quyết định; thiếu căn cứ trả Chưa xác định.",
    version: "v1.0", status: "testing", trigger: "lead_ready", conditions: { lead_status: ["new", "assigned"], has_contact: true }, inputs: ["Form đăng ký", "Danh mục sản phẩm"],
    allowed: ["lead", "product"], tools: ["crm.read", "create_draft", "notify_owner"], quality: "Phân loại có lý do; thay đổi phân loại lưu phiên bản; sales xác nhận trước cập nhật CRM", budget: "200000", quota: 100, timeout: 30, retries: 3,
    owner: "hung", proposed: "hung", approved: ["trung", vn("2026-11-18", "14:00")], configured: ["huy", vn("2026-11-19", "09:00")], evalVersion: "v1.0", evalAt: vn("2026-11-19", "09:30")
  },
  {
    key: "meeting_prep", name: "Agent chuẩn bị cuộc hẹn", description: "Khi sales yêu cầu: tóm tắt lịch sử khách/cơ hội được cấp quyền, câu hỏi cần làm rõ và tài liệu nguồn. Không dùng ghi chú riêng của người khác.",
    version: "v1.0", status: "enabled", trigger: "user_request", conditions: { activity_kind: "meeting", within_hours: 24 }, inputs: ["Cuộc hẹn", "Cơ hội", "Hoạt động đã làm"],
    allowed: ["customer", "opportunity", "activity", "quote"], tools: ["crm.read", "create_draft", "notify_owner"], quality: "Câu hỏi làm rõ bám tiêu chí giai đoạn; nêu rõ phần còn thiếu", budget: "200000", quota: 80, timeout: 30, retries: 2,
    owner: "hung", proposed: "hung", approved: ["trung", vn("2026-11-05", "10:00")], configured: ["huy", vn("2026-11-05", "15:00")], evalVersion: "v1.0", evalAt: vn("2026-11-05", "15:30")
  },
  {
    key: "call_summary", name: "Agent tóm tắt tư vấn", description: "Tóm tắt cuộc gọi/cuộc hẹn đã có transcript hợp lệ thành ghi chú nháp; sales sửa và xác nhận, giữ liên kết nguồn.",
    version: "v0.9", status: "draft", trigger: "activity_done", conditions: { activity_kind: ["call", "meeting"], requires_transcript: true }, inputs: ["Ghi chú cuộc gọi", "Transcript (khi được phép ghi âm)"],
    allowed: ["activity", "opportunity"], tools: ["crm.read", "create_draft"], quality: "Tóm tắt không thêm cam kết không có trong nguồn", budget: "150000", quota: 60, timeout: 45, retries: 2,
    owner: "hung", proposed: "hung", pending: { fields: { description: "Bổ sung bước tách cam kết của khách thành việc nháp" }, proposed_by: M("hung"), proposed_at: vn("2026-11-21", "16:00"), reason: "Sales mất thời gian ghi lại cam kết sau cuộc gọi" }
  },
  {
    key: "follow_up", name: "Agent soạn follow-up", description: "Soạn bản nháp nội dung, kênh đề xuất và lý do cho cơ hội quá hạn bước tiếp hoặc khách im lặng. Con người xem người nhận, nội dung, thời điểm và xác nhận gửi.",
    version: "v1.1", status: "enabled", trigger: "user_request", conditions: { opportunity_status: "open", next_action_overdue_or_silent_days: 3 }, inputs: ["Cơ hội", "Người liên hệ", "Quyền liên hệ", "Báo giá hiện hành"],
    allowed: ["opportunity", "customer", "contact", "quote", "message"], tools: ["crm.read", "create_draft", "notify_owner"], quality: "Không nêu giá chưa duyệt; tôn trọng quyền liên hệ; không tự gửi", budget: "300000", quota: 50, timeout: 60, retries: 2,
    owner: "hung", proposed: "hung", approved: ["trung", vn("2026-11-06", "10:00")], configured: ["huy", vn("2026-11-06", "16:00")], evalVersion: "v1.1", evalAt: vn("2026-11-06", "16:30")
  },
  {
    key: "data_quality", name: "Agent kiểm tra chất lượng CRM", description: "Tìm cơ hội thiếu bước tiếp/giá trị/ngày chốt, lead thiếu liên hệ, khách thiếu người phụ trách; tạo việc nháp bổ sung.",
    version: "v1.0", status: "enabled", trigger: "schedule_weekly", conditions: { cron: "Thứ Hai 07:00", scope: "người kích hoạt" }, inputs: ["Cơ hội mở", "Lead đang xử lý", "Khách hàng"],
    allowed: ["lead", "customer", "opportunity"], tools: ["crm.read", "create_draft", "notify_owner"], quality: "Mỗi vấn đề có bản ghi nguồn", budget: "150000", quota: 20, timeout: 60, retries: 2,
    owner: "trung", proposed: "trung", approved: ["trung", vn("2026-11-07", "09:00")], configured: ["huy", vn("2026-11-07", "11:00")], evalVersion: "v1.0", evalAt: vn("2026-11-07", "11:30")
  },
  {
    key: "pipeline_analysis", name: "Agent phân tích pipeline", description: "Tổng hợp pipeline theo giai đoạn (chỉ bản ghi được xem), rủi ro, cơ hội thiếu giá trị không cộng thành 0.",
    version: "v1.1", status: "disabled", trigger: "user_request", conditions: { period: "tháng hiện tại" }, inputs: ["Cơ hội", "Giai đoạn", "Xác suất quy ước"],
    allowed: ["opportunity", "report"], tools: ["crm.read", "create_draft"], quality: "Tổng khớp danh sách nguồn; không trộn số đã thu với số đã chốt", budget: "100000", quota: 30, timeout: 60, retries: 1,
    owner: "trung", proposed: "trung", approved: ["trung", vn("2026-11-20", "10:00")], configured: ["huy", vn("2026-11-21", "09:00")], evalVersion: "v1.0", evalAt: vn("2026-11-10", "10:00")
  },
  {
    key: "handoff_brief", name: "Agent soạn brief bàn giao", description: "Sau khi chốt thắng: soạn brief bàn giao từ báo giá đã chấp nhận, cam kết, trạng thái thanh toán đọc từ tài chính; CSKH xác nhận khi nhận.",
    version: "v1.0", status: "testing", trigger: "opportunity_won", conditions: { opportunity_status: "won", handoff_status: ["not_sent", "needs_info"] }, inputs: ["Cơ hội thắng", "Báo giá đã chấp nhận", "Bàn giao", "Thanh toán"],
    allowed: ["opportunity", "quote", "handoff", "payment"], tools: ["crm.read", "create_draft", "notify_owner"], quality: "Không coi chốt thắng là đã thu tiền", budget: "100000", quota: 40, timeout: 45, retries: 2,
    owner: "trung", proposed: "hoa", approved: ["trung", vn("2026-11-21", "11:00")], configured: ["huy", vn("2026-11-22", "09:00")], evalVersion: "v1.0", evalAt: vn("2026-11-22", "09:20")
  }
];

const agentId = (key: string) => `agt_${key}`;

// ---------------------------------------------------------------- Đầu ra AI mẫu (phải hợp lệ theo zAiOutput)

function out(o: Partial<AiOutput>): AiOutput {
  return zAiOutput.parse({ schema_version: "crm-1.0", status: "complete", answer: [], priorities: [], missing: [], proposals: [], sources: [], limits: [], flags: [], ...o });
}

const SRC = {
  opp102: { record_type: "opportunity" as const, record_id: OPP.o102, label: "OPP-102 · Coaching AI · Công ty Minh An", as_of: vn("2026-11-18", "16:00"), link: `/opportunities/${OPP.o102}` },
  opp104: { record_type: "opportunity" as const, record_id: OPP.o104, label: "OPP-104 · Triển khai AI Agent · Công ty An Phát", as_of: vn("2026-11-04"), link: `/opportunities/${OPP.o104}` },
  opp105: { record_type: "opportunity" as const, record_id: OPP.o105, label: "OPP-105 · Coaching AI · Công ty Bình Minh", as_of: vn("2026-11-21", "16:00"), link: `/opportunities/${OPP.o105}` },
  q102v3: { record_type: "quote" as const, record_id: QV.q102v3, label: "Q-102 / v3 · chờ duyệt", as_of: vn("2026-11-22", "16:00"), link: "/quotes/quo_102" },
  lead110: { record_type: "lead" as const, record_id: LEAD.l110, label: "LD-110 · Công ty Khánh Hưng", as_of: vn("2026-11-23", "09:22"), link: `/leads/${LEAD.l110}` },
  minhan: { record_type: "customer" as const, record_id: CUS.minhAn, label: "KH-001 · Công ty Minh An", as_of: vn("2026-11-16", "10:00"), link: `/customers/${CUS.minhAn}` }
};

const ASK_OUTPUT = out({
  answer: [
    { text: "Ưu tiên OPP-102 và OPP-104.", source_ids: [OPP.o102, QV.q102v3, OPP.o104] },
    { text: "Công ty Minh An (OPP-102): báo giá Q-102 / v3 (giảm 10%) đang chờ Đức Hùng hoặc Đức Trung duyệt, chưa phải báo giá đã phát hành; bước tiếp “Duyệt báo giá Q-102 / v3” hạn 11:00 hôm nay.", source_ids: [OPP.o102, QV.q102v3] },
    { text: "Công ty An Phát (OPP-104): bước tiếp “Gửi đề xuất giải pháp” đã quá hạn 2 ngày (hạn 17:00 20/11).", source_ids: [OPP.o104] },
    { text: "Tôi đề xuất tạo việc nhắc xử lý dưới dạng bản nháp; chưa thực hiện thay đổi nào.", source_ids: [OPP.o102, OPP.o104] }
  ],
  priorities: [
    { record_type: "opportunity", record_id: OPP.o102, label: "OPP-102 · Công ty Minh An", reason: "Báo giá Q-102 / v3 đang chờ duyệt, chưa phải báo giá đã phát hành; bước tiếp hạn 11:00 hôm nay", source_ids: [OPP.o102, QV.q102v3] },
    { record_type: "opportunity", record_id: OPP.o104, label: "OPP-104 · Công ty An Phát", reason: "Bước tiếp “Gửi đề xuất giải pháp” đã quá hạn 2 ngày", source_ids: [OPP.o104] }
  ],
  proposals: [
    { kind: "task_draft", title: "Nhắc duyệt Q-102 / v3", target_type: "opportunity", target_id: OPP.o102, channel: null, body: "Nhắc Đức Hùng hoặc Đức Trung xem và quyết định báo giá Q-102 / v3 trước 11:00 hôm nay. Không tự đổi giá, không tự duyệt.", due_at: vn("2026-11-23", "11:00"), reason: "Báo giá đang chờ duyệt; bước tiếp của OPP-102 phụ thuộc quyết định duyệt", needs_confirmation: ["Người thực hiện", "Hạn nhắc"], source_ids: [OPP.o102, QV.q102v3] },
    { kind: "task_draft", title: "Cập nhật OPP-104", target_type: "opportunity", target_id: OPP.o104, channel: null, body: "Liên hệ Công ty An Phát, cập nhật kết quả và đặt bước tiếp có hạn cho OPP-104 (bước cũ: “Gửi đề xuất giải pháp”).", due_at: vn("2026-11-23", "17:00"), reason: "Bước tiếp đã quá hạn 2 ngày", needs_confirmation: ["Người thực hiện", "Hạn xử lý"], source_ids: [OPP.o104] }
  ],
  sources: [SRC.opp102, SRC.q102v3, SRC.opp104]
});

const TRIAGE_OUT = out({
  answer: [
    { text: "LD-110: nhu cầu “Coaching AI cho ban giám đốc”; nhóm sản phẩm: Coaching AI doanh nghiệp. Lý do: Khách chọn sản phẩm trên form đăng ký.", source_ids: [LEAD.l110] },
    { text: "Ngân sách: Chưa xác định; quyền quyết định: Chưa xác định (AI không suy luận hai mục này).", source_ids: [LEAD.l110] }
  ],
  proposals: [{ kind: "note_draft", title: "Phân loại LD-110 (triage-rules-1)", target_type: "lead", target_id: LEAD.l110, channel: null, body: "Nhu cầu: Coaching AI cho ban giám đốc\nNhóm sản phẩm: Coaching AI doanh nghiệp\nNgân sách: Chưa xác định\nQuyền quyết định: Chưa xác định", due_at: null, reason: "Phân loại theo nội dung form và danh mục sản phẩm", needs_confirmation: ["Kết quả phân loại"], source_ids: [LEAD.l110] }],
  sources: [SRC.lead110]
});

const TRIAGE_MISSING = out({ status: "insufficient_data", missing: ["Form chưa có nội dung nhu cầu hoặc sản phẩm quan tâm"], limits: ["Chưa đủ dữ liệu để trả lời chắc chắn; không suy đoán."] });

const FOLLOW_OUT = out({
  answer: [{ text: "Đã soạn bản nháp email gửi Trần Đình Phát cho OPP-104. Chưa gửi: người phụ trách xem người nhận, nội dung, thời điểm rồi xác nhận.", source_ids: [OPP.o104] }],
  proposals: [{ kind: "follow_up_draft", title: "Follow-up OPP-104 · Trần Đình Phát", target_type: "opportunity", target_id: OPP.o104, channel: "email", body: "Kính gửi anh/chị Trần Đình Phát,\n\nCảm ơn anh/chị đã dành thời gian trao đổi về Triển khai AI Agent cho doanh nghiệp.\nBước tiếp theo đề xuất: gửi đề xuất giải pháp.\nAnh/chị có thể dành 15 phút trao đổi thêm trong tuần này không ạ?\n\nTrân trọng,\nMinh Anh", due_at: null, reason: "Bước tiếp quá hạn; khách chưa ghi nhận từ chối email chăm sóc", needs_confirmation: ["Người nhận: Trần Đình Phát (email)", "Nội dung bản nháp", "Thời điểm gửi"], source_ids: [OPP.o104] }],
  sources: [SRC.opp104]
});

const PREP_OUT = out({
  answer: [
    { text: "Cuộc hẹn discovery với Công ty Bình Minh lúc 14:00 hôm nay cho OPP-105 (giai đoạn Discovery).", source_ids: [OPP.o105] },
    { text: "Câu hỏi cần làm rõ: 1) Ai tham gia quyết định? 2) Khung ngân sách dự kiến? 3) Mục tiêu đo được cho đội bán lẻ?", source_ids: [OPP.o105] }
  ],
  missing: ["Chưa có hoạt động đã hoàn thành để tham khảo"],
  proposals: [{ kind: "call_plan", title: "Kịch bản cuộc hẹn Công ty Bình Minh", target_type: "opportunity", target_id: OPP.o105, channel: null, body: "1. Ai tham gia quyết định?\n2. Khung ngân sách dự kiến?\n3. Mục tiêu đo được?", due_at: vn("2026-11-23", "13:30"), reason: "Cuộc hẹn lúc 14:00 hôm nay", needs_confirmation: ["Người thực hiện", "Nội dung kịch bản"], source_ids: [OPP.o105] }],
  sources: [SRC.opp105]
});

function step(key: string, label: string, tool: string, status: string, at: string | null, extra: Row = {}): Row {
  return { key, label, tool, target_type: null, target_id: null, status, started_at: at, finished_at: at, result: null, error: null, cost_vnd: status === "done" ? 2 : 0, attempt: status === "pending" ? 0 : 1, ...extra };
}

export function tables(world: Record<string, Row[]>): Record<string, Row[]> {
  const ai_agents: Row[] = AGENTS.map((a) => ({
    id: agentId(a.key), tenant_id: T, key: a.key, name: a.name, description: a.description, agent_version: a.version, status: a.status, enabled: a.status === "enabled",
    trigger: a.trigger, conditions: a.conditions, inputs: a.inputs, allowed_data: a.allowed, tools: a.tools, output_quality: a.quality, monthly_budget_vnd: a.budget, daily_quota: a.quota,
    timeout_seconds: a.timeout, max_retries: a.retries, owner_member_id: M(a.owner), proposed_by: M(a.proposed), approved_by: a.approved ? M(a.approved[0]) : null, approved_at: a.approved?.[1] ?? null,
    configured_by: a.configured ? M(a.configured[0]) : null, configured_at: a.configured?.[1] ?? null, pending_change: a.pending ?? null,
    last_eval: a.evalVersion ? { evaluation_id: `aev_g7_${a.key}`, agent_version: a.evalVersion, set_version: "golden-50-v1", cases_total: 50, passed: 50, permission_errors: 0, content_errors: 0, run_at: a.evalAt } : null,
    created_at: AT, updated_at: a.configured?.[1] ?? a.approved?.[1] ?? AT, version: a.approved ? (a.configured ? 3 : 2) : 1
  }));
  const ai_evaluations: Row[] = AGENTS.filter((a) => a.evalVersion).map((a) => ({
    id: `aev_g7_${a.key}`, tenant_id: T, agent_id: agentId(a.key), agent_version: a.evalVersion, cases_total: 50, passed: 50, permission_errors: 0, content_errors: 0, draft_acceptance_rate: null,
    details: goldenDetails(), run_by: M(a.configured?.[0] ?? "huy"), run_at: a.evalAt
  }));

  const ask = vn("2026-11-23", "09:20");
  const ai_runs: Row[] = [
    {
      id: "air_g7_ask_0920", tenant_id: T, agent_id: agentId("assistant"), agent_key: "assistant", agent_version: "v1.2", kind: "assistant.ask", title: "Hỏi: Hôm nay nên ưu tiên cơ hội nào?", trigger: "user", delegated_by: M("minhanh"), actor: "agent:assistant",
      scope: { intent: "priorities", member_id: M("minhanh"), scope: "own" }, sources: ASK_OUTPUT.sources, tool_calls: [{ tool: "crm.read", result: "ok", records: 18 }, { tool: "cite.opportunity", result: "ok", records: 2 }],
      steps: [], status: "succeeded", progress: 100, input_redacted: { question_chars: 33, intent: "priorities" }, output: ASK_OUTPUT, error: null, cost_vnd: "3", tokens: 1450, idempotency_key: null, is_dry_run: false, approved_by: null,
      stop_requested_at: null, stop_requested_by: null, started_at: ask, finished_at: ask, duration_ms: 180, created_at: ask
    },
    {
      id: "air_g7_000021", tenant_id: T, agent_id: agentId("lead_triage"), agent_key: "lead_triage", agent_version: "v1.0", kind: "agent.dry_run", title: "Chạy thử phân loại lead trên dữ liệu mô phỏng", trigger: "manual", delegated_by: M("hung"), actor: "agent:lead_triage",
      scope: { dataset: "mô phỏng", run_no: 21 }, sources: TRIAGE_OUT.sources, tool_calls: [{ tool: "crm.read", result: "ok", records: 1 }, { tool: "create_draft", result: "skipped", detail: "Chạy thử: không tạo bản nháp thật" }],
      steps: [step("read", "Đọc dữ liệu mô phỏng", "crm.read", "done", vn("2026-11-22", "10:00")), step("draft:lead_110", "Phân loại LD-110", "create_draft", "done", vn("2026-11-22", "10:00"), { target_type: "lead", target_id: LEAD.l110, result: { outcome: "Đã tạo nháp (mô phỏng)" } })],
      status: "succeeded", progress: 100, input_redacted: { leads: 1 }, output: TRIAGE_OUT, error: null, cost_vnd: "2", tokens: 820, idempotency_key: "agent:agt_lead_triage:dry-021", is_dry_run: true, approved_by: null,
      stop_requested_at: null, stop_requested_by: null, started_at: vn("2026-11-22", "10:00"), finished_at: vn("2026-11-22", "10:00"), duration_ms: 95, created_at: vn("2026-11-22", "10:00")
    },
    {
      id: "air_g7_000022", tenant_id: T, agent_id: agentId("lead_triage"), agent_key: "lead_triage", agent_version: "v1.0", kind: "agent.dry_run", title: "Chạy thử: lead thiếu nhu cầu", trigger: "manual", delegated_by: M("hung"), actor: "agent:lead_triage",
      scope: { dataset: "mô phỏng", run_no: 22 }, sources: [], tool_calls: [{ tool: "crm.read", result: "ok", records: 1 }],
      steps: [step("read", "Đọc dữ liệu mô phỏng", "crm.read", "done", vn("2026-11-22", "10:05")), step("draft:sample", "Phân loại lead thiếu nhu cầu", "create_draft", "done", vn("2026-11-22", "10:05"), { result: { outcome: "Thiếu dữ liệu: không suy đoán" } })],
      status: "succeeded", progress: 100, input_redacted: { leads: 1 }, output: TRIAGE_MISSING, error: null, cost_vnd: "1", tokens: 300, idempotency_key: "agent:agt_lead_triage:dry-022", is_dry_run: true, approved_by: null,
      stop_requested_at: null, stop_requested_by: null, started_at: vn("2026-11-22", "10:05"), finished_at: vn("2026-11-22", "10:05"), duration_ms: 60, created_at: vn("2026-11-22", "10:05")
    },
    {
      id: "air_g7_000023", tenant_id: T, agent_id: agentId("lead_triage"), agent_key: "lead_triage", agent_version: "v1.0", kind: "agent.dry_run", title: "Chạy thử: bước cần công cụ ngoài quyền", trigger: "manual", delegated_by: M("hung"), actor: "agent:lead_triage",
      scope: { dataset: "mô phỏng", run_no: 23 }, sources: [], tool_calls: [{ tool: "crm.read", result: "ok", records: 1 }, { tool: "export_customer_list", result: "denied", code: "TOOL_DENIED" }],
      steps: [step("read", "Đọc dữ liệu mô phỏng", "crm.read", "done", vn("2026-11-22", "10:10")), step("export", "Xuất danh sách lead (bị chặn)", "export_customer_list", "denied", vn("2026-11-22", "10:10"), { error: "TOOL_DENIED: công cụ ngoài danh sách được phép" })],
      status: "blocked", progress: 50, input_redacted: { leads: 1 }, output: null, error: "TOOL_DENIED: Công cụ export_customer_list nằm ngoài danh sách được phép của agent", cost_vnd: "1", tokens: 120, idempotency_key: "agent:agt_lead_triage:dry-023", is_dry_run: true, approved_by: null,
      stop_requested_at: null, stop_requested_by: null, started_at: vn("2026-11-22", "10:10"), finished_at: vn("2026-11-22", "10:10"), duration_ms: 40, created_at: vn("2026-11-22", "10:10")
    },
    {
      id: "air_g7_fu_2211", tenant_id: T, agent_id: agentId("follow_up"), agent_key: "follow_up", agent_version: "v1.1", kind: "agent.run", title: "Soạn follow-up cơ hội quá hạn", trigger: "manual", delegated_by: M("minhanh"), actor: "agent:follow_up",
      scope: { member_id: M("minhanh"), scope: "own", run_no: 18 }, sources: FOLLOW_OUT.sources, tool_calls: [{ tool: "crm.read", result: "ok", records: 22 }, { tool: "create_draft", result: "ok", records: 1 }, { tool: "notify_owner", result: "ok" }],
      steps: [step("read", "Đọc dữ liệu trong phạm vi quyền", "crm.read", "done", vn("2026-11-22", "17:00")), step(`draft:${OPP.o104}`, "Soạn follow-up OPP-104", "create_draft", "done", vn("2026-11-22", "17:00"), { target_type: "opportunity", target_id: OPP.o104, result: { draft_id: "aid_g7_fu_104" } }), step("notify", "Thông báo kết quả cho người kích hoạt", "notify_owner", "done", vn("2026-11-22", "17:00"))],
      status: "succeeded", progress: 100, input_redacted: { opportunities: 1 }, output: FOLLOW_OUT, error: null, cost_vnd: "4", tokens: 1300, idempotency_key: "agent:agt_follow_up:fu-2211", is_dry_run: false, approved_by: null,
      stop_requested_at: null, stop_requested_by: null, started_at: vn("2026-11-22", "17:00"), finished_at: vn("2026-11-22", "17:01"), duration_ms: 900, created_at: vn("2026-11-22", "17:00")
    },
    {
      id: "air_g7_prep_0905", tenant_id: T, agent_id: agentId("meeting_prep"), agent_key: "meeting_prep", agent_version: "v1.0", kind: "agent.run", title: "Chuẩn bị cuộc hẹn hôm nay", trigger: "manual", delegated_by: M("minhanh"), actor: "agent:meeting_prep",
      scope: { member_id: M("minhanh"), scope: "own", run_no: 19 }, sources: PREP_OUT.sources, tool_calls: [{ tool: "crm.read", result: "ok", records: 22 }, { tool: "create_draft", result: "ok", records: 1 }, { tool: "notify_owner", result: "ok" }],
      steps: [step("read", "Đọc dữ liệu trong phạm vi quyền", "crm.read", "done", vn("2026-11-23", "09:05")), step(`draft:${OPP.o105}`, "Chuẩn bị cuộc hẹn Bình Minh", "create_draft", "done", vn("2026-11-23", "09:05"), { target_type: "opportunity", target_id: OPP.o105, result: { draft_id: "aid_g7_prep_105" } }), step("notify", "Thông báo kết quả cho người kích hoạt", "notify_owner", "done", vn("2026-11-23", "09:05"))],
      status: "succeeded", progress: 100, input_redacted: { opportunities: 1 }, output: PREP_OUT, error: null, cost_vnd: "3", tokens: 1100, idempotency_key: "agent:agt_meeting_prep:prep-2311", is_dry_run: false, approved_by: null,
      stop_requested_at: null, stop_requested_by: null, started_at: vn("2026-11-23", "09:05"), finished_at: vn("2026-11-23", "09:05"), duration_ms: 420, created_at: vn("2026-11-23", "09:05")
    },
    {
      id: "air_g7_dq_2211", tenant_id: T, agent_id: agentId("data_quality"), agent_key: "data_quality", agent_version: "v1.0", kind: "agent.run", title: "Kiểm tra chất lượng CRM (dừng giữa chừng)", trigger: "manual", delegated_by: M("trung"), actor: "agent:data_quality",
      scope: { member_id: M("trung"), scope: "tenant", run_no: 17 }, sources: [], tool_calls: [{ tool: "crm.read", result: "ok", records: 64 }, { tool: "create_draft", result: "ok", records: 1 }],
      steps: [
        step("read", "Đọc dữ liệu trong phạm vi quyền", "crm.read", "done", vn("2026-11-22", "16:00")),
        step(`draft:${OPP.o104}`, "Kiểm tra dữ liệu OPP-104", "create_draft", "done", vn("2026-11-22", "16:00"), { target_type: "opportunity", target_id: OPP.o104, result: { draft_id: "aid_g7_dq_104" } }),
        step(`draft:${OPP.o107}`, "Kiểm tra dữ liệu OPP-107", "create_draft", "stopped", null, { target_type: "opportunity", target_id: OPP.o107, error: "Dừng theo yêu cầu trước khi chạy bước này" }),
        step("notify", "Thông báo kết quả cho người kích hoạt", "notify_owner", "stopped", null, { error: "Dừng theo yêu cầu trước khi chạy bước này" })
      ],
      status: "stopped", progress: 50, input_redacted: { opportunities: 2 }, output: null, error: "Dừng theo yêu cầu: Dừng kiểm tra để rà soát quy tắc", cost_vnd: "2", tokens: 600, idempotency_key: "agent:agt_data_quality:dq-2211", is_dry_run: false, approved_by: null,
      stop_requested_at: vn("2026-11-22", "16:00"), stop_requested_by: M("trung"), started_at: vn("2026-11-22", "16:00"), finished_at: vn("2026-11-22", "16:01"), duration_ms: 1200, created_at: vn("2026-11-22", "16:00")
    }
  ];

  const ai_drafts: Row[] = [
    { id: "aid_g7_0920_1", tenant_id: T, run_id: "air_g7_ask_0920", kind: "task_draft", target_type: "opportunity", target_id: OPP.o102, payload: { ...ASK_OUTPUT.proposals[0], tool: "create_task", proposal_index: 0 }, source_ids: [OPP.o102, QV.q102v3], status: "draft", blocked_reason: null, created_by: M("minhanh"), created_at: ask, confirmed_by: null, confirmed_at: null, executed_ref: null, version: 1 },
    { id: "aid_g7_0920_2", tenant_id: T, run_id: "air_g7_ask_0920", kind: "task_draft", target_type: "opportunity", target_id: OPP.o104, payload: { ...ASK_OUTPUT.proposals[1], tool: "create_task", proposal_index: 1 }, source_ids: [OPP.o104], status: "draft", blocked_reason: null, created_by: M("minhanh"), created_at: ask, confirmed_by: null, confirmed_at: null, executed_ref: null, version: 1 },
    { id: "aid_g7_fu_104", tenant_id: T, run_id: "air_g7_fu_2211", kind: "follow_up_draft", target_type: "opportunity", target_id: OPP.o104, payload: { ...FOLLOW_OUT.proposals[0], tool: "create_message_draft", proposal_index: 0 }, source_ids: [OPP.o104], status: "discarded", blocked_reason: "Đã gọi điện trực tiếp, không cần email", created_by: M("minhanh"), created_at: vn("2026-11-22", "17:00"), confirmed_by: M("minhanh"), confirmed_at: vn("2026-11-22", "17:30"), executed_ref: null, version: 2 },
    { id: "aid_g7_prep_105", tenant_id: T, run_id: "air_g7_prep_0905", kind: "call_plan", target_type: "opportunity", target_id: OPP.o105, payload: { ...PREP_OUT.proposals[0], tool: "create_task", proposal_index: 0 }, source_ids: [OPP.o105], status: "draft", blocked_reason: null, created_by: M("minhanh"), created_at: vn("2026-11-23", "09:05"), confirmed_by: null, confirmed_at: null, executed_ref: null, version: 1 },
    { id: "aid_g7_dq_104", tenant_id: T, run_id: "air_g7_dq_2211", kind: "task_draft", target_type: "opportunity", target_id: OPP.o104, payload: { kind: "task_draft", title: "Bổ sung dữ liệu OPP-104", target_type: "opportunity", target_id: OPP.o104, channel: null, body: "Cập nhật: bước tiếp quá hạn từ 17:00 20/11.", due_at: vn("2026-11-22", "17:00"), reason: "Kiểm tra chất lượng CRM", needs_confirmation: ["Người thực hiện", "Hạn xử lý"], source_ids: [OPP.o104], tool: "create_task", proposal_index: 0 }, source_ids: [OPP.o104], status: "draft", blocked_reason: null, created_by: M("trung"), created_at: vn("2026-11-22", "16:00"), confirmed_by: null, confirmed_at: null, executed_ref: null, version: 1 }
  ];

  const assistant_threads: Row[] = [{ id: "ath_g7_minhanh_0920", tenant_id: T, member_id: M("minhanh"), title: "Hôm nay nên ưu tiên cơ hội nào?", context_type: null, context_id: null, created_at: ask, updated_at: ask }];
  const assistant_messages: Row[] = [
    { id: "amsg_g7_0920_q", tenant_id: T, thread_id: "ath_g7_minhanh_0920", role: "user", content: "Hôm nay nên ưu tiên cơ hội nào?", output: null, run_id: null, created_at: ask },
    { id: "amsg_g7_0920_a", tenant_id: T, thread_id: "ath_g7_minhanh_0920", role: "assistant", content: null, output: ASK_OUTPUT, run_id: "air_g7_ask_0920", created_at: ask }
  ];

  // Sao lưu: đếm dòng theo bảng của doanh nghiệp tại thời điểm dựng dữ liệu mô phỏng (bản ghi mẫu, không kèm dữ liệu để khôi phục)
  const counts: Record<string, number> = {};
  for (const [t, rows] of Object.entries(world)) {
    const n = rows.filter((r) => r.tenant_id === T).length;
    if (n) counts[t] = n;
  }
  const backups: Row[] = ["2026-11-21", "2026-11-22", "2026-11-23"].map((d, i) => ({
    id: `bkp_g7_${d.replaceAll("-", "")}`, tenant_id: T, kind: "scheduled", status: "succeeded", encrypted: true, row_counts: counts, checksum: sha({ d, counts }), started_at: vn(d, "02:00"), finished_at: vn(d, "02:04"), created_by: null,
    snapshot_enc: null, snapshot_bytes: null, manifest: { sample: true, note: "Bản ghi mẫu: không kèm dữ liệu khôi phục; tạo bản sao lưu mới để kiểm thử khôi phục thật", index: i }
  }));
  const restore_tests: Row[] = [{
    id: "rst_g7_20261122", tenant_id: T, backup_id: "bkp_g7_20261122", status: "passed", rpo_minutes: 1440, rto_minutes: "18.50", run_by: M("huy"), run_at: vn("2026-11-22", "10:00"),
    checks: [
      { key: "row_counts", label: "Số dòng theo bảng khớp bản sao lưu", ok: true, detail: "Diễn tập mẫu trên môi trường thử nghiệm", sample: true },
      { key: "acl", label: "Chia sẻ bản ghi và quyền đọc theo thành viên khớp", ok: true, detail: "Diễn tập mẫu", sample: true },
      { key: "merge_mapping", label: "Ánh xạ bản ghi hợp nhất còn nguyên", ok: true, detail: "Diễn tập mẫu", sample: true },
      { key: "audit", label: "Nhật ký kiểm soát khôi phục đủ và chống sửa", ok: true, detail: "Diễn tập mẫu", sample: true }
    ]
  }];

  const ops_alerts: Row[] = [
    { id: "opa_g7_webhook", tenant_id: T, kind: "webhook_failed", severity: "high", detail: "Webhook tài chính fin-evt-0917 xử lý lỗi; cần kiểm tra rồi phát lại có kiểm soát", object_type: "webhook_receipt", object_id: "whr_g7_fin_0917", status: "open", created_at: vn("2026-11-23", "08:45"), resolved_at: null, resolved_by: null },
    { id: "opa_g7_sla", tenant_id: T, kind: "lead_sla", severity: "medium", detail: "Lead chờ nhận của đội Sales doanh nghiệp sắp hết hạn SLA nhận", object_type: "team", object_id: TEAM.b2b, status: "open", created_at: vn("2026-11-23", "09:25"), resolved_at: null, resolved_by: null },
    { id: "opa_g7_denied", tenant_id: T, kind: "access_denied", severity: "medium", detail: "Nhiều yêu cầu đọc hồ sơ ngoài phạm vi bị từ chối trong 1 giờ từ một tài khoản marketing", object_type: "member", object_id: M("nam"), status: "acknowledged", created_at: vn("2026-11-22", "15:10"), resolved_at: null, resolved_by: null },
    { id: "opa_g7_stop", tenant_id: T, kind: "agent_stopped", severity: "low", detail: "Agent kiểm tra chất lượng CRM bị dừng giữa chừng theo yêu cầu; bước đã chạy được ghi nhận", object_type: "ai_run", object_id: "air_g7_dq_2211", status: "resolved", created_at: vn("2026-11-22", "16:00"), resolved_at: vn("2026-11-22", "17:00"), resolved_by: M("trung") },
    { id: "opa_g7_zalo", tenant_id: T, kind: "integration", severity: "low", detail: "Zalo OA chưa kết nối: tin Zalo chỉ lưu ở trạng thái nháp", object_type: "integration", object_id: "int_zalo_oa", status: "open", created_at: vn("2026-11-20", "08:00"), resolved_at: null, resolved_by: null }
  ];

  const wh = (id: string, source: string, event: string, type: string, status: string, at: string, extra: Row = {}): Row => ({
    id, tenant_id: T, source, event_id: event, event_type: type, signature_ok: status !== "rejected_signature", sent_at: at, status, error: null, attempts: 1, payload_redacted: { type, ref: event }, correlation_id: `trc_g7_${event}`, received_at: at,
    processed_at: status === "processed" ? at : null, replayed_by: null, ...extra
  });
  const webhook_receipts: Row[] = [
    wh("whr_g7_wf_0921", "lead_form", "wf-20261123-03", "lead.submitted", "processed", vn("2026-11-23", "09:21"), { payload_redacted: { type: "lead.submitted", form: "dang-ky-coaching", fields: ["full_name", "phone", "email", "need"] } }),
    wh("whr_g7_wf_0921_dup", "lead_form", "wf-20261123-03#gui-lai-2", "lead.submitted", "duplicate", vn("2026-11-23", "09:22"), { error: "Sự kiện trùng (form gửi lại); không tạo lead mới" }),
    wh("whr_g7_fin_0917", "finance", "fin-evt-0917", "payment.received", "failed", vn("2026-11-23", "08:44"), { error: "Không tìm thấy đơn hàng tương ứng trong CRM; chờ đối soát rồi phát lại", payload_redacted: { type: "payment.received", order_ref: "ORD-2026-0999", fields: ["amount", "currency", "occurred_at"] } }),
    wh("whr_g7_ord_0101", "orders", "ord-evt-0101", "order.linked", "processed", vn("2026-11-10", "16:05")),
    wh("whr_g7_wf_bad", "lead_form", "wf-unsigned-0800:rejected_signature", "lead.submitted", "rejected_signature", vn("2026-11-23", "08:00"), { error: "Chữ ký không hợp lệ", payload_redacted: null })
  ];

  const record_shares: Row[] = [
    { id: "rs_g7_tuan_minhan", tenant_id: T, object_type: "customer", object_id: CUS.minhAn, member_id: M("tuan"), team_id: null, access: "read", reason: "Hỗ trợ chuẩn bị đề xuất cho chi nhánh TP.HCM (OPP-108)", granted_by: M("minhanh"), granted_at: vn("2026-11-20", "10:00"), expires_at: vn("2026-12-31", "17:00"), revoked_at: null, revoked_by: null },
    { id: "rs_g7_tuan_opp104_old", tenant_id: T, object_type: "opportunity", object_id: OPP.o104, member_id: M("tuan"), team_id: null, access: "read", reason: "Nhờ góp ý giải pháp AI Agent", granted_by: M("minhanh"), granted_at: vn("2026-11-10", "09:00"), expires_at: null, revoked_at: vn("2026-11-18", "17:00"), revoked_by: M("minhanh") }
  ];

  const automation_freezes: Row[] = [
    { id: "frz_g7_dq_2211", tenant_id: T, scope_type: "agent", scope_id: agentId("data_quality"), reason: "Dừng kiểm tra để rà soát quy tắc", active: false, frozen_by: M("trung"), frozen_at: vn("2026-11-22", "16:00"), unfrozen_by: M("trung"), unfrozen_at: vn("2026-11-22", "17:00"), unfreeze_reason: "Đã rà soát quy tắc kiểm tra" }
  ];

  const export_jobs: Row[] = [
    { id: "exp_g7_hung_2211", tenant_id: T, kind: "opportunities", filters: { status: "open" }, status: "expired", row_count: 7, excluded_count: 0, scope_snapshot: { scope: "team", member_id: M("hung"), ids: [] }, content: null, token_hash: null, expires_at: vn("2026-11-22", "15:10"), download_count: 1, created_by: M("hung"), created_at: vn("2026-11-22", "15:00"), finished_at: vn("2026-11-22", "15:00"), error: null }
  ];

  return { ai_agents, ai_evaluations, ai_runs, ai_drafts, assistant_threads, assistant_messages, backups, restore_tests, ops_alerts, webhook_receipts, record_shares, automation_freezes, export_jobs };
}

export const extraOrder: string[] = [];
