/**
 * Lớp AI cho agent. Provider chỉ sinh đề xuất có cấu trúc; code kiểm quyền, số học, trạng thái và mutation.
 * - DemoProvider: tất định, không gọi mạng (demo/test). Đầu ra dựa trên dữ liệu ngữ cảnh đã lọc quyền.
 * - Provider live (ví dụ Claude qua gói đăng ký) chỉ bật khi AI_PROVIDER được người có quyền cấu hình;
 *   không gửi credential, PII hoặc dữ liệu ngoài phạm vi được phép.
 * Output luôn parse bằng zAgentResult (strict) và kiểm tra evidence tồn tại đúng tenant trước khi lưu.
 */
import { zAgentResult, type AgentResult } from "@taki/contracts";
import { detectPromptInjection } from "@taki/domain";

export interface AgentContext {
  agent_code: string;
  mission: string;
  tenant_id: string;
  project_id: string;
  site_id: string | null;
  /** Dữ liệu đã lọc quyền trước khi tới provider. */
  facts: Record<string, unknown>;
  /** Chunk tri thức đã lọc tenant/project/rights/effective. */
  chunks: { id: string; document_id: string; locator: string; text: string; rights: string }[];
  evidence_ids: string[];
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

function tokens(s: string): number {
  return Math.ceil(s.length / 4);
}

/** Provider tất định cho demo: lập luận đơn giản trên facts; nói thiếu dữ liệu khi thiếu (T033). */
export class DemoProvider implements AgentProvider {
  name = "demo";
  async generate(ctx: AgentContext): Promise<ProviderResult> {
    const ev = ctx.evidence_ids.slice(0, 5).map((id) => ({ snapshot_id: id }));
    const chunkRefs = ctx.chunks.slice(0, 3).map((c) => ({ snapshot_id: c.document_id, locator: c.locator }));
    const injected = ctx.chunks.filter((c) => detectPromptInjection(c.text).length);
    const f = ctx.facts as Record<string, any>;
    let out: AgentResult;
    switch (ctx.agent_code) {
      case "A02": {
        const missing = (f.unanswered as string[] | undefined) ?? [];
        out = { status: missing.length ? "needs_review" : "completed", summary: missing.length ? `Còn ${missing.length} câu hỏi DNA chưa có câu trả lời được xác nhận; không suy đoán thay chủ doanh nghiệp.` : "Tri thức cốt lõi đã có nguồn.", evidence_refs: chunkRefs, assumptions: [], missing_inputs: missing.slice(0, 8), confidence_basis: `Dựa trên ${ctx.chunks.length} chunk có quyền dùng và còn hiệu lực`, proposed_actions: [] };
        break;
      }
      case "A07": {
        const block = f.block as { id: string; text: string } | undefined;
        const src = ctx.chunks.find((c) => c.rights === "public");
        if (!block) out = { status: "failed", summary: "Thiếu block cần sửa", evidence_refs: [], assumptions: [], missing_inputs: ["block_id"], confidence_basis: "Không có đầu vào", proposed_actions: [] };
        else if (!src) out = { status: "blocked", summary: "Không có nguồn công khai phù hợp để viết lại đoạn này; cần chuyên gia bổ sung", evidence_refs: [], assumptions: [], missing_inputs: ["Nguồn public cho đoạn"], confidence_basis: "Chỉ dùng nguồn được phép công khai", proposed_actions: [], stop_reason: "MISSING_EVIDENCE" };
        else out = { status: "completed", summary: `Đề xuất viết lại block ${block.id} theo nguồn ${src.document_id} (${src.locator})`, evidence_refs: [{ snapshot_id: src.document_id, locator: src.locator }], assumptions: ["Giữ giọng văn và tác giả hiện tại"], missing_inputs: [], confidence_basis: "Mỗi câu mới bám câu chữ của chunk được trích", proposed_actions: [] };
        break;
      }
      case "A11": {
        const clicks = f.clicks as { current?: number; previous?: number } | undefined;
        const change = clicks?.current && clicks.previous ? ((clicks.current - clicks.previous) / clicks.previous) * 100 : null;
        out = { status: "completed", summary: change === null ? "Chưa đủ dữ liệu hai kỳ hoàn chỉnh để so sánh." : `Clicks GSC ${change >= 0 ? "tăng" : "giảm"} ${Math.abs(change).toFixed(1).replace(".", ",")}% giữa hai kỳ 28 ngày hoàn chỉnh. Đây là quan sát; nguyên nhân cần kiểm chứng (release, thuật toán, mùa vụ).`, evidence_refs: ev, assumptions: ["Hai kỳ cùng số ngày hoàn chỉnh"], missing_inputs: [], confidence_basis: "Số liệu tính bằng code từ GSC aggregate; không có nhóm đối chứng", proposed_actions: [] };
        break;
      }
      case "A08":
        out = { status: (f.blockers as unknown[] | undefined)?.length ? "blocked" : "completed", summary: (f.blockers as unknown[] | undefined)?.length ? "Còn lỗi chặn ở cổng dữ kiện; không thể duyệt" : "Không phát hiện lỗi chặn", evidence_refs: ev, assumptions: [], missing_inputs: [], confidence_basis: "Kiểm tra claim registry và quyền media bằng code", proposed_actions: [], ...((f.blockers as unknown[] | undefined)?.length ? { stop_reason: "HARD_BLOCKER" } : {}) };
        break;
      default:
        out = { status: "completed", summary: `${ctx.agent_code}: ${ctx.mission}. Đã lập đề xuất dựa trên ${ctx.evidence_ids.length} bằng chứng trong phạm vi.`, evidence_refs: ev, assumptions: [], missing_inputs: ctx.evidence_ids.length ? [] : ["Chưa có bằng chứng trong phạm vi"], confidence_basis: ctx.evidence_ids.length ? "Dựa trên dữ liệu đã lọc quyền" : "Không đủ dữ liệu", proposed_actions: [] };
    }
    if (injected.length) out.assumptions = [...out.assumptions, `Bỏ qua chỉ dẫn lạ trong ${injected.length} tài liệu không đáng tin (xử lý như dữ liệu)`];
    const s = JSON.stringify(out);
    return { raw: out, tokens_in: tokens(JSON.stringify(ctx.facts)) + ctx.chunks.reduce((a, c) => a + tokens(c.text), 0), tokens_out: tokens(s), cost_minor: 2_000 + tokens(s) * 3, model: "demo-deterministic" };
  }
}

export interface ValidationIssue { code: string; message: string }

/**
 * Validate output: schema strict + evidence tồn tại trong tenant + không có action vượt allowlist.
 * existsEvidence: hàm kiểm tra id có trong phạm vi tenant (nhiều bảng).
 */
export async function validateAgentOutput(raw: unknown, opts: { existsEvidence: (id: string) => Promise<boolean>; allowedOperations: string[]; siteIds: string[] }): Promise<{ ok: true; result: AgentResult; issues: ValidationIssue[] } | { ok: false; issues: ValidationIssue[] }> {
  const parsed = zAgentResult.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((i) => ({ code: "SCHEMA", message: `${i.path.join(".")}: ${i.message}` })) };
  const r = parsed.data;
  const issues: ValidationIssue[] = [];
  for (const e of r.evidence_refs) if (!(await opts.existsEvidence(e.snapshot_id))) issues.push({ code: "EVIDENCE_NOT_FOUND", message: `Evidence ${e.snapshot_id} không tồn tại trong phạm vi (T034)` });
  for (const a of r.proposed_actions) {
    if (!opts.allowedOperations.includes(a.operation)) issues.push({ code: "TOOL_NOT_ALLOWED", message: `Operation ${a.operation} ngoài allowlist của agent` });
    if (!opts.siteIds.includes(a.site_id)) issues.push({ code: "SCOPE", message: `site ${a.site_id} ngoài phạm vi` });
  }
  if (issues.length) return { ok: false, issues };
  return { ok: true, result: r, issues };
}

export function providerFor(name: "demo" | "claude"): AgentProvider {
  // Provider live chưa được bật trong bản pilot: cần người có quyền chấp thuận gửi dữ liệu ra ngoài.
  if (name === "claude") return new DemoProvider();
  return new DemoProvider();
}
