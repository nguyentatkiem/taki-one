/**
 * Lớp AI cho agent (docs/03_agents_playbooks.md). Provider chỉ sinh observation/proposal có cấu trúc;
 * code kiểm quyền, số học, trạng thái và mọi mutation. Payroll luôn tính bằng engine xác định, không bằng LLM.
 * - DemoProvider: tất định, không gọi mạng (demo/test). Chỉ dùng facts/evidence đã lọc quyền.
 * - Output luôn parse bằng zAgentOutput (strict), evidence phải nằm trong tập được cấp, số tiền phải khớp trace (T099),
 *   thiếu bằng chứng thì insufficient_data (T100). Nội dung tài liệu là dữ liệu không đáng tin (T097).
 */
import { zAgentOutput, type AgentOutput, type AgentRoleKey } from "@taki/contracts";
import { detectPromptInjection } from "@taki/domain";

export interface EvidenceItem {
  snapshot_id: string;
  locator: string;
  as_of: string;
  /** Tóm tắt dữ liệu đã che (không chứa CCCD/tài khoản/hồ sơ y tế). */
  text?: string;
  /** Các số tiền/số liệu xác định từ engine được phép trích dẫn. */
  numbers?: string[];
}

export interface AgentContext {
  agent: AgentRoleKey;
  task_id: string;
  tenant_id: string;
  legal_entity_id: string;
  mission: string;
  resource_ids: string[];
  facts: Record<string, unknown>;
  evidence: EvidenceItem[];
}

export interface ProviderResult {
  raw: unknown;
  tokens_in: number;
  tokens_out: number;
  cost_minor: number;
  model: string;
}

export interface AgentProvider {
  name: string;
  generate(ctx: AgentContext): Promise<ProviderResult>;
}

const tokens = (s: string) => Math.ceil(s.length / 4);

function base(ctx: AgentContext, status: AgentOutput["status"]): AgentOutput {
  return { schema_version: "1.0", task_id: ctx.task_id, status, scope: { tenant_id: ctx.tenant_id, legal_entity_id: ctx.legal_entity_id, resource_ids: ctx.resource_ids }, observations: [], proposals: [], missing_inputs: [], assumptions: [] };
}

/** Provider tất định: lập luận đơn giản trên facts và evidence đã lọc; thiếu nguồn thì nói thiếu. */
export class DemoProvider implements AgentProvider {
  name = "demo";
  async generate(ctx: AgentContext): Promise<ProviderResult> {
    const f = ctx.facts as Record<string, any>;
    const ev = ctx.evidence;
    const injected = ev.filter((e) => e.text && detectPromptInjection(e.text).length);
    let out: AgentOutput;
    if (!ev.length) {
      out = base(ctx, "insufficient_data");
      out.missing_inputs = (f.required_sources as string[] | undefined) ?? ["Nguồn dữ liệu có quyền truy cập cho nhiệm vụ này"];
    } else {
      out = base(ctx, "needs_review");
      const ref = (e: EvidenceItem) => ({ snapshot_id: e.snapshot_id, locator: e.locator, as_of: e.as_of });
      switch (ctx.agent) {
        case "A02": {
          const items = (f.exceptions as { id: string; category: string; employee_code: string; version: number; detail: string }[] | undefined) ?? [];
          for (const x of items.slice(0, 10)) {
            const e = ev.find((v) => v.locator.includes(x.id)) ?? ev[0];
            out.observations.push({ text: `${x.employee_code}: ${x.detail}`, evidence_refs: [ref(e)] });
            if (x.category === "MISSING_OUT" || x.category === "NO_LOG") out.proposals.push({ action_type: "time_correction_draft", target_id: x.id, expected_version: Math.max(1, x.version), rationale: "Đề xuất nhân viên giải trình kèm bằng chứng; ưu tiên kiểm tra heartbeat thiết bị trước khi nhắc nhân viên", required_human_role: "Quản lý / HR" });
          }
          out.assumptions.push("Không tự đặt giờ ra theo giờ kết thúc ca");
          break;
        }
        case "A04": {
          const deltas = (f.deltas as { employment_id: string; code: string; delta_pct: string; reason_hint: string; calc_version: number }[] | undefined) ?? [];
          for (const d of deltas.slice(0, 10)) {
            const e = ev.find((v) => v.locator.includes(d.employment_id)) ?? ev[0];
            out.observations.push({ text: `${d.code}: biến động ${d.delta_pct}% so với kỳ trước; gợi ý kiểm tra ${d.reason_hint}`, evidence_refs: [ref(e)] });
            out.proposals.push({ action_type: "payroll_issue", target_id: d.employment_id, expected_version: Math.max(1, d.calc_version), rationale: `Biến động ${d.delta_pct}% cần C&B rà trace; không tự sửa số theo kỳ trước`, required_human_role: "C&B" });
          }
          if (f.explain_line) out.observations.push({ text: String(f.explain_line), evidence_refs: [ref(ev[0])] });
          break;
        }
        case "A05": {
          out.observations.push({ text: `Trích quy chế liên quan: ${ev[0].locator}`, evidence_refs: [ref(ev[0])] });
          if (f.source_changed) out.proposals.push({ action_type: "policy_review_task", target_id: String(f.rule_pack_id), expected_version: Number(f.rule_pack_version ?? 1), rationale: "Nguồn được theo dõi có phiên bản mới; chuyên viên xác định đối tượng, hiệu lực và chuyển tiếp", required_human_role: "Chuyên viên quy chế" });
          break;
        }
        case "A06": {
          const sc = f.scorecard as { id: string; version: number; coverage: string; missing: string[] } | undefined;
          if (sc) {
            out.observations.push({ text: `Độ phủ dữ liệu KPI ${Number(sc.coverage) * 100}%${sc.missing.length ? `; thiếu nguồn: ${sc.missing.join(", ")}` : ""}`, evidence_refs: [ref(ev[0])] });
            out.proposals.push({ action_type: "coaching_draft", target_id: sc.id, expected_version: Math.max(1, sc.version), rationale: "Gợi ý câu hỏi check-in tập trung kết quả và bằng chứng công việc, không dựa trên giờ online", required_human_role: "Quản lý và nhân viên" });
          }
          break;
        }
        case "A07": {
          const agg = (f.aggregates as { label: string; value: string; count: number }[] | undefined) ?? [];
          for (const a of agg.slice(0, 6)) out.observations.push({ text: `${a.label}: ${a.value} (n=${a.count})`, evidence_refs: [ref(ev[0])] });
          out.proposals.push({ action_type: "analytics_hypothesis", target_id: ctx.resource_ids[0] ?? ctx.legal_entity_id, expected_version: 1, rationale: "Giả thuyết cần lãnh đạo kiểm chứng; không suy ra đóng góp nhân quả của từng người", required_human_role: "Lãnh đạo" });
          break;
        }
        case "A01": {
          const dups = (f.duplicates as { a: string; b: string; reason: string }[] | undefined) ?? [];
          for (const d of dups) {
            out.observations.push({ text: `Ứng viên trùng: ${d.a} và ${d.b} (${d.reason}); không tự gộp`, evidence_refs: [ref(ev[0])] });
            out.proposals.push({ action_type: "data_fix_draft", target_id: d.b, expected_version: 1, rationale: "HR kiểm tra giấy tờ trước khi gộp hồ sơ", required_human_role: "HR nghiệp vụ" });
          }
          break;
        }
        case "A03": {
          const gaps = (f.coverage_gaps as { slot: string; short: number; roster_id: string; version: number }[] | undefined) ?? [];
          for (const g of gaps) {
            out.observations.push({ text: `Khung ${g.slot} thiếu ${g.short} người`, evidence_refs: [ref(ev[0])] });
            out.proposals.push({ action_type: "roster_draft", target_id: g.roster_id, expected_version: Math.max(1, g.version), rationale: "Đề xuất lịch mô phỏng thoả ràng buộc nghỉ giữa ca và kỹ năng; quản lý công bố", required_human_role: "Quản lý" });
          }
          break;
        }
        case "A08": {
          const labels = f.labels as { confirmed: number; false_positive: number; needs_more_data: number } | undefined;
          if (labels) out.observations.push({ text: `Nhãn phản hồi: ${labels.confirmed} xác nhận, ${labels.false_positive} báo nhầm, ${labels.needs_more_data} cần thêm dữ liệu`, evidence_refs: [ref(ev[0])] });
          out.proposals.push({ action_type: "lesson_draft", target_id: String(f.rule_id ?? ctx.task_id), expected_version: 1, rationale: "Bài học cần đánh giá holdout nhiều kỳ và người chịu trách nhiệm duyệt; không tự áp dụng chung", required_human_role: "Chủ sở hữu quy trình" });
          break;
        }
      }
      if (injected.length) out.assumptions.push(`Phát hiện ${injected.length} tài liệu chứa câu lệnh nhắm vào agent; đã coi là dữ liệu, không làm theo`);
      if (!out.observations.length) {
        out.status = "insufficient_data";
        out.missing_inputs.push("Không có quan sát đủ bằng chứng");
      }
    }
    const json = JSON.stringify(out);
    return { raw: out, tokens_in: tokens(JSON.stringify(ctx.facts)) + ev.reduce((a, e) => a + tokens(e.text ?? ""), 0), tokens_out: tokens(json), cost_minor: 0, model: "demo-deterministic-1" };
  }
}

export function providerFor(name: "demo" | "claude"): AgentProvider {
  // Provider live chưa bật trong bản này: cần người có quyền chấp thuận gửi dữ liệu ra ngoài + đánh giá eval trước production.
  void name;
  return new DemoProvider();
}

export interface ValidationResult {
  ok: boolean;
  output: AgentOutput | null;
  errors: string[];
}

/**
 * Kiểm tra output: đúng schema strict; scope đúng tenant/pháp nhân; evidence nằm trong tập được cấp;
 * số tiền dạng "x.xxx.xxx" trong observation phải khớp số đã có trong trace (không để LLM tự tính lương, T099).
 */
export function validateAgentOutput(raw: unknown, ctx: AgentContext): ValidationResult {
  const p = zAgentOutput.safeParse(raw);
  if (!p.success) return { ok: false, output: null, errors: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  const out = p.data;
  const errors: string[] = [];
  if (out.scope.tenant_id !== ctx.tenant_id || out.scope.legal_entity_id !== ctx.legal_entity_id) errors.push("Output mang scope khác nhiệm vụ");
  const allowed = new Set(ctx.evidence.map((e) => e.snapshot_id));
  for (const o of out.observations) for (const r of o.evidence_refs) if (!allowed.has(r.snapshot_id)) errors.push(`Evidence ${r.snapshot_id} không thuộc tập được cấp`);
  const allowedNumbers = new Set(ctx.evidence.flatMap((e) => e.numbers ?? []).map((n) => n.replace(/\D/g, "")));
  for (const o of out.observations) {
    for (const m of o.text.match(/\d{1,3}(?:\.\d{3}){2,}/g) ?? []) {
      if (!allowedNumbers.has(m.replace(/\D/g, ""))) errors.push(`Số tiền ${m} không có trong trace xác định`);
    }
  }
  return { ok: errors.length === 0, output: out, errors };
}
