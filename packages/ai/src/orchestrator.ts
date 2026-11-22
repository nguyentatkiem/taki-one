/**
 * Chạy một lượt trợ lý: mô hình lập kế hoạch → gọi tool qua gateway (tối đa vài vòng) → soạn câu trả lời
 * → validator đối chiếu nguồn. Hết thời gian (T58): trả trạng thái timeout có retry, không mutation,
 * không bỏ qua bước kiểm tra. Kết quả không chứa chain of thought.
 */
import type { AssistantModel, AssistantRunResult, ModelInput, ToolCallOutcome } from "./types";
import { TOOL_SCHEMA_VERSION } from "./types";
import type { ToolGateway } from "./tools";
import { collectEvidence, validateAnswer } from "./validator";
import { fallbackAnswer } from "./demo-provider";

export class AssistantTimeoutError extends Error {
  readonly code = "AI_TIMEOUT";
  constructor(ms: number) {
    super(`Trợ lý không phản hồi trong ${ms} ms`);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new AssistantTimeoutError(ms)), ms);
    (t as unknown as { unref?: () => void }).unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

export async function runAssistant(opts: { model: AssistantModel; gateway: ToolGateway; input: ModelInput; timeoutMs?: number; maxRounds?: number; now?: () => number }): Promise<AssistantRunResult> {
  const now = opts.now ?? (() => Date.now());
  const started = now();
  const timeoutMs = opts.timeoutMs ?? 8000;
  const maxRounds = opts.maxRounds ?? 3;
  const results: ToolCallOutcome[] = [];
  const base = { model_id: opts.model.model_id, prompt_version: opts.model.prompt_version, tool_schema_version: TOOL_SCHEMA_VERSION };
  try {
    const answer = await withTimeout(
      (async () => {
        for (let round = 0; round < maxRounds; round++) {
          const calls = await opts.model.plan(opts.input, results);
          if (!calls.length) break;
          for (const c of calls) results.push(await opts.gateway.call(c.name, c.args));
        }
        return opts.model.compose(opts.input, results);
      })(),
      timeoutMs
    );
    const ev = collectEvidence(results);
    const validation = validateAnswer(answer, ev);
    if (!validation.ok) {
      const fb = fallbackAnswer(opts.input, "Câu trả lời dự kiến viện dẫn số liệu hoặc nguồn không kiểm chứng được nên đã bị từ chối.", validation.errors);
      return { ...base, state: "rejected_by_validator", answer: fb, tool_calls: opts.gateway.log(), source_refs: [], validation, duration_ms: now() - started, error: null };
    }
    return { ...base, state: "ok", answer, tool_calls: opts.gateway.log(), source_refs: answer.citations, validation, duration_ms: now() - started, error: null };
  } catch (e) {
    if (e instanceof AssistantTimeoutError) {
      return { ...base, state: "timeout", answer: null, tool_calls: opts.gateway.log(), source_refs: [], validation: { ok: false, errors: ["timeout"] }, duration_ms: now() - started, error: { code: "AI_TIMEOUT", message_vi: "Trợ lý chưa phản hồi kịp. Dữ liệu vẫn xem được, bạn có thể thử lại.", retryable: true } };
    }
    return { ...base, state: "error", answer: null, tool_calls: opts.gateway.log(), source_refs: [], validation: { ok: false, errors: [(e as Error).message] }, duration_ms: now() - started, error: { code: "AI_ERROR", message_vi: "Trợ lý gặp lỗi khi soạn câu trả lời. Bạn có thể thử lại.", retryable: true } };
  }
}
