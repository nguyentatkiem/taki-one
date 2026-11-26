/**
 * Ghi nhận mỗi lần chạy AI Agent (đặc tả mục 13): agent, người yêu cầu, đầu vào đã giảm dữ liệu, đầu ra có nguồn, lời gọi công cụ,
 * chi phí, cờ (prompt injection...). Trước khi chạy: agent đang bật, AI doanh nghiệp đang bật, không bị dừng (kill switch),
 * còn hạn mức lượt/ngày của người dùng. Gọi NGOÀI ctx.tx; fn chỉ đọc dữ liệu ĐÃ lọc quyền và trả kết quả.
 * AI không tự xác nhận tiền, ký, duyệt, hoàn, đổi người thụ hưởng, xuất hàng loạt hay mở quyền học.
 */
import { DomainError } from "@taki/contracts";
import { newId, scrubTelemetry } from "@taki/domain";
import { estimateCost } from "@taki/ai";
import type { Ctx } from "../context";
import { isFrozen } from "./common";

export interface AiRunOpts {
  agent_key: string;
  question?: string | null;
  input_redacted?: Record<string, unknown>;
  input_chars: number;
  idempotency_key?: string | null;
}

export async function withAiRun<T extends { flags?: string[] }>(ctx: Ctx, opts: AiRunOpts, fn: () => Promise<{ output: T; tool_calls: { tool: string; ok: boolean; note?: string }[] }>): Promise<{ run_id: string; output: T; cost_vnd: number; replayed: boolean }> {
  if (ctx.setting("ai_enabled", true) === false) throw new DomainError("AUTOMATION_FROZEN", "AI đang tắt ở cấp doanh nghiệp");
  const agent = (await ctx.q<{ id: string; status: string; quota_runs_per_day: number }>("SELECT id, status, quota_runs_per_day FROM ai_agents WHERE key = $1", [opts.agent_key]))[0];
  if (!agent) throw new DomainError("NOT_FOUND", "Không có agent này");
  if (agent.status !== "active") throw new DomainError("AUTOMATION_FROZEN", "Agent này đang tạm dừng");
  const fr = await isFrozen(ctx, { agent_id: agent.id });
  if (fr.frozen) throw new DomainError("AUTOMATION_FROZEN", `AI đang dừng: ${fr.reason}`);
  if (opts.idempotency_key) {
    const ex = (await ctx.q<{ id: string; output: T; cost_vnd: number; status: string }>("SELECT id, output, cost_vnd, status FROM ai_runs WHERE idempotency_key = $1", [opts.idempotency_key]))[0];
    if (ex && ex.status === "succeeded") return { run_id: ex.id, output: ex.output, cost_vnd: ex.cost_vnd, replayed: true };
  }
  const dayStart = `${ctx.today()}T00:00:00+07:00`;
  const used = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM ai_runs WHERE requested_by = $1 AND created_at >= $2", [ctx.member.id, dayStart]))[0]?.n ?? 0;
  const quota = Number(ctx.setting("ai_daily_quota_per_user", 30));
  if (used >= quota) throw new DomainError("BUDGET_EXCEEDED", `Đã dùng hết ${quota} lượt AI trong ngày`);
  const id = newId("air");
  const started = ctx.nowIso();
  await ctx.tx((q) => q.query("INSERT INTO ai_runs (id, tenant_id, agent_key, requested_by, question, input_redacted, input_chars, status, idempotency_key, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'running',$8,$9)", [id, ctx.tenant.id, opts.agent_key, ctx.member.id, opts.question ?? null, JSON.stringify(scrubTelemetry(opts.input_redacted ?? {})), opts.input_chars, opts.idempotency_key ?? null, started]));
  try {
    const { output, tool_calls } = await fn();
    const cost = estimateCost(opts.input_chars + JSON.stringify(output ?? null).length);
    await ctx.tx(async (q) => {
      await q.query("UPDATE ai_runs SET status = 'succeeded', output = $2, flags = $3, tool_calls = $4, cost_vnd = $5, finished_at = $6 WHERE id = $1", [id, JSON.stringify(output ?? null), output?.flags ?? [], JSON.stringify(tool_calls), cost.cost_vnd, ctx.nowIso()]);
      await ctx.audit(q, { action: "ai.run", object_type: "ai_run", object_id: id, summary: `Agent ${opts.agent_key} chạy (${tool_calls.length} lời gọi công cụ chỉ đọc)`, actor_type: "agent" });
    });
    return { run_id: id, output, cost_vnd: cost.cost_vnd, replayed: false };
  } catch (e) {
    await ctx.tx((q) => q.query("UPDATE ai_runs SET status = 'failed', error = $2, finished_at = $3 WHERE id = $1", [id, String((e as Error)?.message ?? e).slice(0, 500), ctx.nowIso()]));
    throw e;
  }
}
