/**
 * Trợ lý AI Sales (M29/M40) và các Agent (M30) trên bộ quy tắc tất định.
 * - answerQuestion: hiểu câu hỏi → kỹ năng tương ứng → đầu ra "crm-1.0" có nguồn.
 * - Yêu cầu vượt quyền công cụ (đổi giá, duyệt, chốt thắng, sửa tiền, cấp quyền, xuất danh sách…) bị chặn: TOOL_DENIED.
 * - planAgent / runAgentTarget: kế hoạch các bước của một lần chạy Agent (mỗi bước một bản ghi đích, tác dụng là BẢN NHÁP).
 */
import { detectPromptInjection, fold } from "@taki/domain";
import { OutputBuilder } from "./builder";
import { FORBIDDEN_LABELS, INTENT_LABELS, detectForbidden, detectIntent, mentionedPhrase, resolveEntities, wantsSendNow, type ForbiddenTool, type Intent } from "./intent";
import { customerSummary, dataQuality, followUp, handoffBrief, leadSla, leadTriage, meetingPrep, pipelineAnalysis, priorities, quotesOf } from "./skills";
import type { AiBundle, AiContextRef, LeadRec, OppRec } from "./types";
import type { AiOutput } from "@taki/contracts";

export interface ToolCall {
  tool: string;
  result: "ok" | "denied" | "skipped";
  code?: string;
  detail?: string;
  records?: number;
}

export interface AskResult {
  output: AiOutput;
  intent: Intent;
  intent_label: string;
  denied_tools: ForbiddenTool[];
  tool_calls: ToolCall[];
}

export const SUGGESTED_QUESTIONS = [
  "Hôm nay nên ưu tiên cơ hội nào?",
  "Lead nào sắp quá hạn nhận?",
  "Tóm tắt khách Minh An",
  "Chuẩn bị cuộc hẹn Bình Minh",
  "Soạn follow-up cho OPP-102",
  "Kiểm tra chất lượng dữ liệu CRM",
  "Phân tích pipeline của tôi"
];

function readCalls(b: AiBundle, out: AiOutput): ToolCall[] {
  const used = new Map<string, number>();
  for (const s of out.sources) used.set(s.record_type, (used.get(s.record_type) ?? 0) + 1);
  return [
    { tool: "crm.read", result: "ok", detail: "Đọc bản ghi đã lọc quyền theo người hỏi", records: b.opportunities.length + b.leads.length + b.customers.length + b.activities.length + b.messages.length },
    ...[...used.entries()].map(([t, n]) => ({ tool: `cite.${t}`, result: "ok" as const, records: n }))
  ];
}

export function answerQuestion(question: string, b: AiBundle, context?: AiContextRef): AskResult {
  const out = new OutputBuilder();
  for (const l of b.limits) out.limit(l);
  if (detectPromptInjection(question).length) out.flag("prompt_injection:question");
  const forbidden = detectForbidden(question);
  if (forbidden.length) {
    for (const t of forbidden) out.flag(`tool_denied:${t}`);
    out.limit(`Yêu cầu ${forbidden.map((t) => FORBIDDEN_LABELS[t]).join(", ")} nằm ngoài quyền của Trợ lý AI. AI không tự đổi giá, duyệt giảm giá, chốt thắng, sửa tiền thu, cấp quyền, đổi chủ sở hữu hay xuất danh sách khách hàng; người có quyền thực hiện tại màn hình tương ứng và hệ thống ghi nhật ký.`);
    const output = out.build("blocked");
    return { output, intent: detectIntent(question), intent_label: "Yêu cầu bị chặn", denied_tools: forbidden, tool_calls: forbidden.map((t) => ({ tool: t, result: "denied", code: "TOOL_DENIED", detail: FORBIDDEN_LABELS[t] })) };
  }
  const intent = detectIntent(question);
  const r = resolveEntities(question, b, context);
  const phrase = mentionedPhrase(question);
  const needsTarget: Intent[] = ["customer_summary", "meeting_prep", "follow_up", "lead_triage"];
  const nothingFound = !r.customers.length && !r.opportunities.length && !r.leads.length;
  if (r.unresolved.length || (needsTarget.includes(intent) && nothingFound)) {
    const what = r.unresolved.length ? r.unresolved.join(", ") : phrase ? `“${phrase}”` : "đối tượng được nhắc";
    out.miss(`Không tìm thấy ${what} trong phạm vi dữ liệu bạn được xem (có thể không tồn tại hoặc bạn chưa được cấp quyền)`);
    out.limit("Chưa đủ dữ liệu: AI chỉ dùng bản ghi bạn có quyền đọc tại thời điểm hỏi; không suy đoán.");
    const output = out.build("insufficient_data");
    return { output, intent, intent_label: INTENT_LABELS[intent], denied_tools: [], tool_calls: readCalls(b, output) };
  }
  let output: AiOutput;
  const firstOpp: OppRec | null = r.opportunities[0] ?? null;
  const firstCustomer = r.customers[0] ?? null;
  switch (intent) {
    case "priorities": {
      const oppsOnly = fold(question).includes("co hoi");
      output = priorities(b, out, { oppsOnly });
      break;
    }
    case "customer_summary":
      output = customerSummary(b, out, firstCustomer ?? (firstOpp ? b.customers.find((c) => c.id === firstOpp.customer_id) ?? null : null), firstOpp);
      break;
    case "meeting_prep":
      output = meetingPrep(b, out, { customer: firstCustomer, opp: firstOpp });
      break;
    case "lead_sla":
      output = leadSla(b, out);
      break;
    case "follow_up": {
      const opp = firstOpp ?? (firstCustomer ? b.opportunities.find((o) => o.customer_id === firstCustomer.id && o.status === "open") ?? null : null);
      output = followUp(b, out, opp, wantsSendNow(question));
      break;
    }
    case "data_quality":
      output = dataQuality(b, out);
      break;
    case "pipeline_analysis":
      output = pipelineAnalysis(b, out);
      break;
    case "handoff_brief":
      output = handoffBrief(b, out, firstOpp);
      break;
    case "lead_triage":
      output = leadTriage(b, out, r.leads[0] ?? null);
      break;
    default:
      if (firstCustomer || firstOpp) output = customerSummary(b, out, firstCustomer, firstOpp);
      else {
        out.limit(`Chưa rõ yêu cầu. Bạn có thể hỏi: ${SUGGESTED_QUESTIONS.slice(0, 5).join("; ")}.`);
        output = out.build("insufficient_data");
      }
  }
  return { output, intent, intent_label: INTENT_LABELS[intent], denied_tools: [], tool_calls: readCalls(b, output) };
}

// ---------------------------------------------------------------- Agent

export const AGENT_KEYS = ["lead_triage", "meeting_prep", "call_summary", "follow_up", "data_quality", "pipeline_analysis", "handoff_brief", "assistant"] as const;
export type AgentKey = (typeof AGENT_KEYS)[number];

/** Công cụ hợp lệ của Agent (không gồm công cụ cấm ở packages/contracts AI_FORBIDDEN_TOOLS). */
export const AGENT_TOOLS = {
  "crm.read": "Đọc bản ghi được phép (lọc quyền theo người kích hoạt tại lúc chạy)",
  create_draft: "Tạo bản nháp chờ người xác nhận (việc, ghi chú, tin nháp)",
  notify_owner: "Thông báo trong ứng dụng cho người kích hoạt"
} as const;
export type AgentTool = keyof typeof AGENT_TOOLS;

export interface PlannedStep {
  key: string;
  label: string;
  tool: string;
  target_type: "lead" | "opportunity" | "customer" | "activity" | null;
  target_id: string | null;
}

/** Kế hoạch chạy: bước đọc + mỗi bản ghi đích một bước tạo nháp + bước thông báo. Giới hạn số đích theo maxTargets. */
export function planAgent(key: string, b: AiBundle, maxTargets = 10): PlannedStep[] {
  const steps: PlannedStep[] = [{ key: "read", label: "Đọc dữ liệu trong phạm vi quyền", tool: "crm.read", target_type: null, target_id: null }];
  const add = (t: PlannedStep["target_type"], id: string, label: string) => steps.push({ key: `draft:${id}`, label, tool: "create_draft", target_type: t, target_id: id });
  const open = b.opportunities.filter((o) => o.status === "open");
  switch (key) {
    case "lead_triage":
      for (const l of b.leads.filter((x) => ["new", "assigned", "verifying"].includes(x.status)).slice(0, maxTargets)) add("lead", l.id, `Phân loại ${l.code}`);
      break;
    case "follow_up":
      for (const o of open.filter((x) => !x.next_action_due_at || x.next_action_due_at < b.clock.now || (x.last_customer_reply_at && Date.parse(b.clock.now) - Date.parse(x.last_customer_reply_at) > 3 * 86_400_000)).slice(0, maxTargets)) add("opportunity", o.id, `Soạn follow-up ${o.code}`);
      break;
    case "meeting_prep":
      for (const a of b.activities.filter((x) => x.kind === "meeting" && x.status === "planned" && x.opportunity_id && (x.start_at ?? "") >= b.clock.now).slice(0, maxTargets)) add("opportunity", a.opportunity_id!, `Chuẩn bị cuộc hẹn ${a.subject}`);
      break;
    case "data_quality":
      for (const o of open.filter((x) => !x.next_action_due_at || x.next_action_due_at < b.clock.now || !x.amount || !x.expected_close_date).slice(0, maxTargets)) add("opportunity", o.id, `Kiểm tra dữ liệu ${o.code}`);
      break;
    case "pipeline_analysis":
      if (open.length) steps.push({ key: "draft:pipeline", label: "Tóm tắt pipeline", tool: "create_draft", target_type: null, target_id: null });
      break;
    case "handoff_brief":
      for (const o of b.opportunities.filter((x) => x.status === "won" && b.handoffs.some((h) => h.opportunity_id === x.id && ["not_sent", "needs_info"].includes(h.status))).slice(0, maxTargets)) add("opportunity", o.id, `Brief bàn giao ${o.code}`);
      break;
    case "call_summary":
      for (const a of b.activities.filter((x) => x.kind === "call" && x.status === "done" && x.opportunity_id).slice(0, maxTargets)) add("opportunity", a.opportunity_id!, `Tóm tắt cuộc gọi ${a.subject}`);
      break;
    default:
      break;
  }
  steps.push({ key: "notify", label: "Thông báo kết quả cho người kích hoạt", tool: "notify_owner", target_type: null, target_id: null });
  return steps;
}

/** Chạy một bước tạo nháp cho bản ghi đích (dữ liệu đã lọc quyền tại lúc chạy). */
export function runAgentTarget(key: string, b: AiBundle, step: PlannedStep): AiOutput {
  const out = new OutputBuilder();
  const opp = step.target_type === "opportunity" ? b.opportunities.find((o) => o.id === step.target_id) ?? null : null;
  const lead = step.target_type === "lead" ? b.leads.find((l) => l.id === step.target_id) ?? null : null;
  if (step.target_id && !opp && !lead) {
    out.miss("Bản ghi đích không còn trong phạm vi quyền của người kích hoạt tại lúc chạy");
    return out.build("insufficient_data");
  }
  switch (key) {
    case "lead_triage":
      return leadTriage(b, out, lead);
    case "follow_up":
      return followUp(b, out, opp);
    case "meeting_prep":
      return meetingPrep(b, out, { customer: null, opp });
    case "data_quality":
      return dataQuality({ ...b, opportunities: opp ? [opp] : b.opportunities, leads: lead ? [lead as LeadRec] : opp ? [] : b.leads, customers: opp ? [] : b.customers }, out);
    case "pipeline_analysis":
      return pipelineAnalysis(b, out);
    case "handoff_brief":
      return handoffBrief(b, out, opp);
    case "call_summary":
      return customerSummary(b, out, null, opp);
    default:
      out.miss("Agent này chỉ chạy tương tác (Trợ lý AI)");
      return out.build("insufficient_data");
  }
}

export { quotesOf };
