/**
 * Ghi nhận mỗi lần chạy AI (đặc tả mục 14): run_id, agent_version, trigger, nguồn được dùng, tool call, trạng thái, chi phí, người duyệt.
 * Kiểm tra trước khi chạy: agent bật, không bị Dừng, còn hạn mức tháng của doanh nghiệp và của agent. Retry cùng idempotency_key
 * trả lại kết quả đã có (không lặp tác dụng). Gọi NGOÀI ctx.tx; fn chỉ ĐỌC dữ liệu đã lọc quyền và trả kết quả.
 */
import { DomainError } from "@taki/contracts";
import { newId, scrubTelemetry } from "@taki/domain";
import { estimateCost, AI_MODEL_DEMO } from "@taki/ai";
import type { Ctx } from "../context";
import { isFrozen } from "./common";

export interface AiRunOpts {
  kind: string;
  /** Khoá agent (ai_agents.key): lead_triage, meeting_prep, call_summary, follow_up, data_quality, pipeline_analysis, handoff_brief, assistant. */
  agent_key?: string | null;
  trigger?: string;
  title: string;
  scope: Record<string, unknown>;
  /** Đầu vào đã giảm dữ liệu để lưu (không lưu toàn văn tin nhắn/tài liệu). */
  input_redacted?: Record<string, unknown>;
  input_chars: number;
  idempotency_key?: string | null;
}

export async function withAiRun<T>(ctx: Ctx, opts: AiRunOpts, fn: () => Promise<T>): Promise<{ run_id: string; output: T; cost_vnd: number; tokens: number; model: string }> {
  const agent = opts.agent_key ? (await ctx.q<{ id: string; enabled: boolean; monthly_budget_vnd: string | null; agent_version: string }>("SELECT id, enabled, monthly_budget_vnd, agent_version FROM ai_agents WHERE key = $1", [opts.agent_key]))[0] ?? null : null;
  if (agent && !agent.enabled) throw new DomainError("AUTOMATION_FROZEN", "Agent AI này đang tắt");
  const fr = await isFrozen(ctx, { agent_id: agent?.id ?? null });
  if (fr.frozen) throw new DomainError("AUTOMATION_FROZEN", `AI đang dừng: ${fr.reason}`);
  if (opts.idempotency_key) {
    const ex = (await ctx.q<{ id: string; output: T; cost_vnd: string; tokens: number; status: string }>("SELECT id, output, cost_vnd, tokens, status FROM ai_runs WHERE idempotency_key = $1", [`${ctx.member.id}:${opts.idempotency_key}`]))[0];
    if (ex && ex.status === "succeeded") return { run_id: ex.id, output: ex.output, cost_vnd: Number(ex.cost_vnd), tokens: ex.tokens, model: AI_MODEL_DEMO };
  }
  const est = estimateCost(opts.input_chars);
  const month = ctx.nowIso().slice(0, 7);
  const budget = (await ctx.q<{ limit_vnd: string; spent_vnd: string }>("SELECT limit_vnd, spent_vnd FROM ai_budgets WHERE month = $1", [month]))[0];
  if (budget && Number(budget.spent_vnd) + est.cost_vnd > Number(budget.limit_vnd)) throw new DomainError("BUDGET_EXCEEDED", "Đã hết hạn mức chi phí AI của tháng. Quản trị viên cần điều chỉnh hạn mức.");
  if (agent?.monthly_budget_vnd) {
    const used = (await ctx.q<{ s: string }>("SELECT COALESCE(sum(cost_vnd), 0)::text AS s FROM ai_runs WHERE agent_id = $1 AND created_at >= $2", [agent.id, `${month}-01T00:00:00Z`]))[0];
    if (Number(used?.s ?? 0) + est.cost_vnd > Number(agent.monthly_budget_vnd)) throw new DomainError("BUDGET_EXCEEDED", "Agent này đã dùng hết hạn mức chi phí riêng của tháng.");
  }
  const id = newId("air");
  const started = ctx.nowIso();
  const t0 = Date.now();
  await ctx.tx((q) => q.query("INSERT INTO ai_runs (id, tenant_id, agent_id, agent_key, agent_version, kind, title, trigger, delegated_by, actor, scope, input_redacted, status, progress, idempotency_key, started_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'running',10,$13,$14,$14)", [id, ctx.tenant.id, agent?.id ?? null, opts.agent_key ?? null, agent?.agent_version ?? AI_MODEL_DEMO, opts.kind, opts.title, opts.trigger ?? "user", ctx.member.id, `agent:${opts.agent_key ?? opts.kind}`, JSON.stringify(opts.scope), JSON.stringify(scrubTelemetry(opts.input_redacted ?? {})), opts.idempotency_key ? `${ctx.member.id}:${opts.idempotency_key}` : null, started]));
  try {
    const output = await fn();
    const outChars = JSON.stringify(output ?? null).length;
    const cost = estimateCost(opts.input_chars + outChars);
    await ctx.tx(async (q) => {
      const sources = (output as any)?.sources ?? [];
      await q.query("UPDATE ai_runs SET status = 'succeeded', progress = 100, output = $2, finished_at = $3, duration_ms = $4, cost_vnd = $5, tokens = $6, tool_calls = $7, sources = $8 WHERE id = $1", [id, JSON.stringify(output ?? null), ctx.nowIso(), Date.now() - t0, cost.cost_vnd, cost.tokens, JSON.stringify([{ tool: opts.kind, scope: opts.scope, at: started, result: "ok" }]), JSON.stringify(sources)]);
      await q.query("INSERT INTO ai_budgets (tenant_id, month, limit_vnd, spent_vnd, updated_at) VALUES ($1,$2,2000000,$3,$4) ON CONFLICT (tenant_id, month) DO UPDATE SET spent_vnd = ai_budgets.spent_vnd + $3, updated_at = $4", [ctx.tenant.id, month, cost.cost_vnd, ctx.nowIso()]);
    });
    ctx.emit({ to: [ctx.member.id], type: "ai.run_updated", data: { run_id: id, status: "succeeded" } });
    return { run_id: id, output, cost_vnd: cost.cost_vnd, tokens: cost.tokens, model: AI_MODEL_DEMO };
  } catch (e) {
    await ctx.tx((q) => q.query("UPDATE ai_runs SET status = 'failed', error = $2, finished_at = $3, duration_ms = $4 WHERE id = $1", [id, String((e as Error)?.message ?? e).slice(0, 500), ctx.nowIso(), Date.now() - t0]));
    throw e;
  }
}
