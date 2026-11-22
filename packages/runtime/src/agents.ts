/**
 * Worker agent: mỗi run có mission, scope, input snapshot, tool allowlist, output schema, giới hạn chi phí.
 * Retrieval lọc quyền TRƯỚC khi đưa dữ liệu cho provider (T002, T035): đúng tenant (RLS), đúng project,
 * chỉ nguồn active và chunk còn hiệu lực; nội dung public mới được dùng để viết bài public.
 * Budget: reserve → settle → release. Output sai schema hoặc evidence không tồn tại → failed rõ ràng.
 */
import { providerFor, validateAgentOutput, type AgentContext } from "@taki/ai";
import { available, newId } from "@taki/domain";
import { addSeconds, assertJobScope, writeAudit, type ClaimedJob, type JobOutcome, type RuntimeDeps } from "./common";

export async function scopedChunks(deps: RuntimeDeps, tenantId: string, projectId: string, terms: string[], opts: { publicOnly?: boolean } = {}) {
  const rows = await deps.db.tq<{ id: string; document_id: string; locator: string; text: string; rights: string; terms: string[] }>(
    tenantId,
    `SELECT c.id, c.document_id, c.locator, c.text, d.rights, c.terms FROM source_chunks c JOIN source_documents d ON d.id = c.document_id
     WHERE d.project_id = $1 AND d.state = 'active' AND c.effective AND ($2::boolean = false OR d.rights = 'public')`,
    [projectId, Boolean(opts.publicOnly)]
  );
  const t = terms.map((x) => x.toLowerCase());
  const score = (r: { text: string; terms: string[] }) => t.reduce((a, w) => a + (r.terms.some((x) => x.includes(w) || w.includes(x)) ? 2 : 0) + (r.text.toLowerCase().includes(w) ? 1 : 0), 0);
  return rows.map((r) => ({ ...r, score: score(r) })).filter((r) => !t.length || r.score > 0).sort((a, b) => b.score - a.score).slice(0, 6);
}

const EVIDENCE_TABLES = ["source_documents", "metric_snapshots", "technical_issues", "knowledge_conflicts", "claims", "crawl_runs", "annotations", "incidents", "opportunities", "visibility_runs", "experiments"];

export async function handleAgentJob(deps: RuntimeDeps, job: ClaimedJob): Promise<JobOutcome> {
  const runId = String(job.payload.run_id ?? "");
  if (!(await assertJobScope(deps, job, "agent_runs", runId))) return { state: "invalid_scope", error: "Job không khớp tenant với agent run" };
  const tq = <T extends Record<string, any>>(sql: string, p?: unknown[]) => deps.db.tq<T>(job.tenant_id, sql, p);
  const run = (await tq<{ id: string; project_id: string; site_id: string | null; agent_code: string; mission: string; status: string; cost_estimated_minor: string; input_snapshot_ids: string[]; created_by: string }>("SELECT id, project_id, site_id, agent_code, mission, status, cost_estimated_minor, input_snapshot_ids, created_by FROM agent_runs WHERE id = $1", [runId]))[0];
  if (run.status !== "queued") return { state: "done", result: { skipped: run.status } };
  const def = (await tq<{ tool_allowlist: string[]; status: string; cost_limit_minor: string; prompt_version: string }>("SELECT tool_allowlist, status, cost_limit_minor, prompt_version FROM agent_definitions WHERE code = $1", [run.agent_code]))[0];
  const now = deps.clock.nowIso();
  const fail = async (status: string, reason: string, errors: unknown[] = []) => {
    await tq("UPDATE agent_runs SET status = $2, stop_reason = $3, validation_errors = $4, finished_at = $5 WHERE id = $1", [run.id, status, reason, JSON.stringify(errors), now]);
    return { state: "done" as const, result: { status, reason } };
  };
  if (!def || def.status === "paused") return fail("blocked", "Agent đang tạm dừng");
  const frozen = (await tq<{ reason: string }>("SELECT reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'project' AND scope_id = $1)) LIMIT 1", [run.project_id]))[0];
  if (frozen && ["A07", "A09", "A10"].includes(run.agent_code)) return fail("blocked", `AUTOMATION_FROZEN: ${frozen.reason}`);

  // Ngân sách LLM: giữ chỗ trước khi chạy
  const est = BigInt(run.cost_estimated_minor || "0") || 50_000n;
  const month = now.slice(0, 7);
  const budget = (await tq<{ id: string; cap_minor: string; settled_minor: string; reserved_minor: string }>("SELECT id, cap_minor, settled_minor, reserved_minor FROM budgets WHERE project_id = $1 AND category = 'llm' AND period_month = $2", [run.project_id, month]))[0];
  let reservationId: string | null = null;
  if (budget) {
    const av = available({ cap_minor: BigInt(budget.cap_minor), settled_minor: BigInt(budget.settled_minor), reserved_minor: BigInt(budget.reserved_minor) });
    if (est > av) return fail("blocked", `BUDGET_EXCEEDED: cần ${est}, còn ${av}`);
    reservationId = newId("res");
    await deps.db.tenantTx(job.tenant_id, async (q) => {
      await q.query("INSERT INTO budget_reservations (id, tenant_id, budget_id, job_id, purpose, estimated_minor, reserved_minor, state, created_at) VALUES ($1,$2,$3,$4,$5,$6,$6,'reserved',$7)", [reservationId, job.tenant_id, budget.id, job.id, `${run.agent_code}: ${run.mission}`.slice(0, 200), est.toString(), now]);
      await q.query("UPDATE budgets SET reserved_minor = reserved_minor + $2 WHERE id = $1", [budget.id, est.toString()]);
    });
  }
  await tq("UPDATE agent_runs SET status = 'running', started_at = $2, tool_allowlist = $3, prompt_version = $4 WHERE id = $1", [run.id, now, def.tool_allowlist, def.prompt_version]);

  // Ngữ cảnh đã lọc quyền
  const facts: Record<string, unknown> = { ...(job.payload.facts ?? {}) };
  const terms = String(job.payload.terms ?? run.mission).split(/[\s,]+/).filter((w) => w.length > 2).slice(0, 8);
  const chunks = await scopedChunks(deps, job.tenant_id, run.project_id, terms, { publicOnly: run.agent_code === "A07" });
  if (run.agent_code === "A02") facts.unanswered = (await tq<{ question: string }>("SELECT question FROM knowledge_answers WHERE project_id = $1 AND confirmation IN ('missing','needs_expert') ORDER BY question_no", [run.project_id])).map((r) => r.question);
  if (run.agent_code === "A11") {
    const c = await tq<{ cur: number; prev: number }>("SELECT sum(clicks) FILTER (WHERE date BETWEEN '2026-11-01' AND '2026-11-28')::int AS cur, sum(clicks) FILTER (WHERE date BETWEEN '2026-10-04' AND '2026-10-31')::int AS prev FROM gsc_facts WHERE site_id = $1 AND aggregation_type = 'property' AND property_type = 'domain'", [run.site_id]);
    facts.clicks = { current: c[0]?.cur ?? null, previous: c[0]?.prev ?? null };
  }
  const ctx: AgentContext = { agent_code: run.agent_code, mission: run.mission, tenant_id: job.tenant_id, project_id: run.project_id, site_id: run.site_id, facts, chunks: chunks.map((c) => ({ id: c.id, document_id: c.document_id, locator: c.locator, text: c.text, rights: c.rights })), evidence_ids: run.input_snapshot_ids ?? [] };
  // Ghi tool call: retrieval luôn có trong allowlist của agent tri thức/viết; tool khác bị từ chối và ghi lại
  await tq("INSERT INTO tool_calls (id, tenant_id, run_id, seq, tool, input_redacted, output_summary, allowed, denied_reason, duration_ms, created_at) VALUES ($1,$2,$3,1,'retrieve_scoped',$4,$5,$6,$7,5,$8)", [newId("tc"), job.tenant_id, run.id, JSON.stringify({ terms, filters: { project: run.project_id, rights: run.agent_code === "A07" ? ["public"] : ["public", "internal_only", "licensed"], effective_only: true } }), `${chunks.length} chunk`, def.tool_allowlist.includes("retrieve_scoped") || def.tool_allowlist.includes("read_state") || def.tool_allowlist.includes("read_metrics"), def.tool_allowlist.includes("retrieve_scoped") || def.tool_allowlist.includes("read_state") || def.tool_allowlist.includes("read_metrics") ? null : "Không có tool đọc trong allowlist", now]);

  const provider = providerFor(deps.aiProvider ?? "demo");
  const out = await provider.generate(ctx);
  const sites = (await tq<{ id: string }>("SELECT id FROM sites WHERE project_id = $1", [run.project_id])).map((s) => s.id);
  const v = await validateAgentOutput(out.raw, {
    existsEvidence: async (id) => {
      for (const t of EVIDENCE_TABLES) if ((await tq(`SELECT 1 FROM ${t} WHERE id = $1`, [id])).length) return true;
      return false;
    },
    allowedOperations: run.agent_code === "A10" ? ["content.create", "content.update", "content.schedule"] : run.agent_code === "A09" ? ["links.patch", "schema.patch"] : [],
    siteIds: sites
  });
  const finished = deps.clock.nowIso();
  const actual = BigInt(out.cost_minor);
  await deps.db.tenantTx(job.tenant_id, async (q) => {
    if (budget && reservationId) {
      await q.query("UPDATE budget_reservations SET actual_minor = $2, state = 'settled', settled_at = $3, release_reason = $4 WHERE id = $1", [reservationId, actual.toString(), finished, actual < est ? `Hoàn ${est - actual} phần chưa dùng` : null]);
      await q.query("UPDATE budgets SET reserved_minor = reserved_minor - $2, settled_minor = settled_minor + $3 WHERE id = $1", [budget.id, est.toString(), actual.toString()]);
      await q.query("INSERT INTO usage_events (id, tenant_id, project_id, budget_id, category, units, unit, cost_minor, currency, source, job_id, occurred_at) VALUES ($1,$2,$3,$4,'llm',$5,'token',$6,'VND',$7,$8,$9)", [newId("use"), job.tenant_id, run.project_id, budget.id, out.tokens_in + out.tokens_out, actual.toString(), `${provider.name}:${out.model}`, job.id, finished]);
    }
    if (!v.ok) {
      await q.query("UPDATE agent_runs SET status = 'failed', output = $2, validation_errors = $3, cost_actual_minor = $4, tokens_in = $5, tokens_out = $6, provider = $7, model = $8, stop_reason = 'OUTPUT_INVALID', finished_at = $9 WHERE id = $1", [run.id, JSON.stringify(out.raw), JSON.stringify(v.issues), actual.toString(), out.tokens_in, out.tokens_out, provider.name, out.model, finished]);
    } else {
      await q.query("UPDATE agent_runs SET status = $2, output = $3, validation_errors = '[]'::jsonb, cost_actual_minor = $4, tokens_in = $5, tokens_out = $6, provider = $7, model = $8, stop_reason = $9, finished_at = $10 WHERE id = $1", [run.id, v.result.status, JSON.stringify(v.result), actual.toString(), out.tokens_in, out.tokens_out, provider.name, out.model, v.result.stop_reason ?? null, finished]);
    }
    await writeAudit(q, { tenant_id: job.tenant_id, project_id: run.project_id, actor_id: run.agent_code, actor_name: `Agent ${run.agent_code}`, actor_type: "agent", action: "agent.run_finished", object_type: "agent_run", object_id: run.id, summary: v.ok ? `${run.agent_code}: ${v.result.status}` : `${run.agent_code}: output không hợp lệ (${v.issues.length} lỗi)`, trace_id: job.correlation_id, at: finished });
  });
  return { state: "done", result: { ok: v.ok } };
}

export function nextAgentRunAt(now: string): string {
  return addSeconds(now, 0);
}
