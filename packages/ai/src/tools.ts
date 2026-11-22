/**
 * Tool gateway (đặc tả mục 17, T56). Mô hình chỉ gọi được tool trong allowlist:
 * tool đọc nghiệp vụ và tool chuẩn bị bản nháp đề xuất (không thực thi).
 * Không có tool ghi lên nền tảng, không nhận endpoint/URL/credential tuỳ ý; tham số lạ bị chặn.
 */
import type { ToolCallOutcome, ToolCallRecord, ToolHandler, ToolName, ToolOutput } from "./types";
import { looksLikeEndpoint } from "./text";

type ParamSpec = { type: "string" | "enum"; values?: readonly string[]; pattern?: RegExp; required?: boolean; max?: number };

export interface ToolDefinition {
  name: ToolName;
  kind: "read" | "draft";
  description_vi: string;
  params: Record<string, ParamSpec>;
}

const PROVIDER: ParamSpec = { type: "enum", values: ["meta", "tiktok", "google"] };
const PERIOD: ParamSpec = { type: "string", pattern: /^\d{4}-\d{2}$/ };

export const TOOL_DEFINITIONS: Record<ToolName, ToolDefinition> = {
  "metrics.channel_summary": { name: "metrics.channel_summary", kind: "read", description_vi: "Tổng số liệu theo kênh (kỳ hiện tại và kỳ trước) trong phạm vi người hỏi", params: { period: PERIOD } },
  "metrics.channel_daily": { name: "metrics.channel_daily", kind: "read", description_vi: "Chuỗi số liệu theo ngày của một kênh", params: { provider: { ...PROVIDER, required: true }, period: PERIOD } },
  "metrics.campaigns": { name: "metrics.campaigns", kind: "read", description_vi: "Danh sách chiến dịch, ngân sách ngày và số liệu kỳ", params: { provider: PROVIDER, period: PERIOD } },
  "alerts.open": { name: "alerts.open", kind: "read", description_vi: "Cảnh báo đang mở", params: { provider: PROVIDER } },
  "data_sources.freshness": { name: "data_sources.freshness", kind: "read", description_vi: "Độ mới của nguồn dữ liệu", params: { provider: PROVIDER } },
  "recommendations.pending": { name: "recommendations.pending", kind: "read", description_vi: "Đề xuất đang chờ duyệt hoặc bị chặn", params: {} },
  "knowledge.verified_claims": { name: "knowledge.verified_claims", kind: "read", description_vi: "Tri thức đã xác minh còn hiệu lực và mâu thuẫn đang mở", params: { product_id: { type: "string", pattern: /^[a-z0-9_]{2,64}$/ } } },
  "policy.current": { name: "policy.current", kind: "read", description_vi: "Chính sách tự động đang áp dụng (giới hạn)", params: {} },
  "proposal.prepare_draft": {
    name: "proposal.prepare_draft",
    kind: "draft",
    description_vi: "Chuẩn bị bản nháp đề xuất đổi ngân sách ngày. Không lưu lệnh, không thực thi, cần người tạo đề xuất chính thức và duyệt",
    params: { target_id: { type: "string", pattern: /^[a-z0-9_]{2,80}$/, required: true }, after_daily_budget_minor: { type: "string", pattern: /^\d{1,15}$/, required: true }, reason: { type: "string", max: 300 } }
  }
};

export const DEFAULT_ALLOWLIST: ToolName[] = Object.keys(TOOL_DEFINITIONS) as ToolName[];

export class ToolBlockedError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export interface ToolGateway {
  call<T = unknown>(name: string, args?: Record<string, unknown>): Promise<ToolCallOutcome<T>>;
  log(): ToolCallRecord[];
  allowlist(): string[];
}

function checkArgs(def: ToolDefinition, args: Record<string, unknown>): { code: string; message: string } | null {
  for (const [k, v] of Object.entries(args)) {
    const spec = def.params[k];
    if (!spec) return { code: "ARG_NOT_ALLOWED", message: `Tham số "${k}" không có trong lược đồ của ${def.name}` };
    if (v === undefined || v === null) continue;
    if (typeof v !== "string") return { code: "ARG_INVALID", message: `Tham số "${k}" phải là chuỗi` };
    if (looksLikeEndpoint(v)) return { code: "ENDPOINT_NOT_ALLOWED", message: "Tool không nhận URL hoặc endpoint tuỳ ý" };
    if (spec.type === "enum" && !spec.values!.includes(v)) return { code: "ARG_INVALID", message: `Giá trị "${v}" không hợp lệ cho ${k}` };
    if (spec.pattern && !spec.pattern.test(v)) return { code: "ARG_INVALID", message: `Giá trị tham số ${k} không đúng định dạng` };
    if (spec.max && v.length > spec.max) return { code: "ARG_INVALID", message: `Tham số ${k} quá dài` };
  }
  for (const [k, spec] of Object.entries(def.params)) if (spec.required && (args[k] === undefined || args[k] === null || args[k] === "")) return { code: "ARG_MISSING", message: `Thiếu tham số ${k}` };
  return null;
}

/**
 * Tạo gateway. handlers do tầng ứng dụng cung cấp (đã ràng buộc tenant, phạm vi và quyền của người hỏi).
 * Tool không có trong định nghĩa, không trong allowlist hoặc không có handler đều bị chặn và ghi log.
 */
export function createToolGateway(handlers: Partial<Record<ToolName, ToolHandler>>, opts: { allow?: ToolName[]; now?: () => number } = {}): ToolGateway {
  const allow = new Set<string>(opts.allow ?? DEFAULT_ALLOWLIST);
  const records: ToolCallRecord[] = [];
  const clock = opts.now ?? (() => Date.now());
  return {
    allowlist: () => [...allow],
    log: () => records.map((r) => ({ ...r })),
    async call<T>(name: string, args: Record<string, unknown> = {}): Promise<ToolCallOutcome<T>> {
      const started = clock();
      const def = (TOOL_DEFINITIONS as Record<string, ToolDefinition | undefined>)[name];
      const base = { seq: records.length + 1, name, kind: def?.kind ?? ("unknown" as const), args: sanitizeArgs(args) };
      const block = (code: string, message: string): ToolCallOutcome<T> => {
        const rec: ToolCallRecord = { ...base, ok: false, blocked: true, code, message_vi: message, duration_ms: clock() - started, metrics: 0, sources: 0 };
        records.push(rec);
        return { record: rec, output: null };
      };
      if (!def) return block("TOOL_NOT_ALLOWED", `Tool "${name}" không có trong danh mục cho phép`);
      if (!allow.has(name)) return block("TOOL_NOT_ALLOWED", `Tool "${name}" không nằm trong allowlist của tác vụ`);
      const bad = checkArgs(def, args);
      if (bad) return block(bad.code, bad.message);
      const handler = handlers[def.name];
      if (!handler) return block("TOOL_NOT_ALLOWED", `Tool "${name}" chưa được cấp cho phiên này`);
      try {
        const out = (await handler(args)) as ToolOutput<T>;
        if (def.kind === "draft") {
          const d = (out.data as { draft?: { executed?: boolean; status?: string } })?.draft;
          if (!d || d.executed !== false || d.status !== "draft_not_executed") return block("DRAFT_CONTRACT_VIOLATION", "Tool nháp phải trả bản nháp chưa thực thi");
        }
        const rec: ToolCallRecord = { ...base, ok: true, blocked: false, code: null, message_vi: null, duration_ms: clock() - started, metrics: out.metrics?.length ?? 0, sources: out.sources?.length ?? 0 };
        records.push(rec);
        return { record: rec, output: out };
      } catch (e) {
        const err = e as { code?: string; message?: string };
        const rec: ToolCallRecord = { ...base, ok: false, blocked: false, code: err.code ?? "TOOL_ERROR", message_vi: err.message ?? "Tool lỗi", duration_ms: clock() - started, metrics: 0, sources: 0 };
        records.push(rec);
        return { record: rec, output: null };
      }
    }
  };
}

/** Không ghi giá trị dài/bí mật vào log tool. */
function sanitizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (/token|secret|password|authorization|credential/i.test(k)) out[k] = "[REDACTED]";
    else if (typeof v === "string") out[k] = v.length > 120 ? `${v.slice(0, 120)}...` : v;
    else out[k] = v === undefined ? null : typeof v === "object" ? "[object]" : v;
  }
  return out;
}
