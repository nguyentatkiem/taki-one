/**
 * S37 Trung tâm điều phối AI Agent: 12 agent definition (mission, input, output, giới hạn, tool allowlist, prompt,
 * model, giới hạn chi phí, trạng thái, eval), run gần đây (chi phí chỉ khi cost.read), DAG công việc của A01,
 * tạm dừng/tiếp tục agent (policy.approve hoặc Owner) có expected_version + audit, huỷ run đang chờ.
 * Khởi chạy và trace dùng API runtime có sẵn (POST /agent-runs, GET /agent-runs/:id/trace).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { findCycle, topoOrder, available } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { qint, qstr, userNames } from "./g6-common";

const AGENT_COST_ESTIMATE: Record<string, number> = { A01: 80_000, A02: 60_000, A03: 120_000, A04: 90_000, A05: 50_000, A06: 150_000, A07: 250_000, A08: 60_000, A09: 70_000, A10: 20_000, A11: 80_000, A12: 60_000 };

/** Luồng phối hợp chuẩn: A01 điều phối; các vai trò chuyển giao theo cạnh (đề xuất, không tự ghi website). */
const PIPELINE = {
  supervisor: "A01",
  nodes: ["A03", "A04", "A06", "A07", "A08", "A10", "A11"],
  edges: [["A03", "A04"], ["A04", "A06"], ["A06", "A07"], ["A07", "A08"], ["A08", "A10"], ["A10", "A11"]] as [string, string][]
};

interface DefRow { id: string; code: string; name: string; mission: string; inputs: string; outputs: string; limits: string; tool_allowlist: string[]; prompt_version: string; model: string; cost_limit_minor: string; time_limit_s: number; status: string; eval_status: Record<string, unknown>; version: number; paused_from: string | null; paused_reason: string | null; updated_at: Date | null }

function canManageAgents(ctx: Ctx) {
  return ctx.has("policy.approve") || ctx.roles.includes("owner");
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/agents", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("agent.read");
    const p = ctx.requireProject();
    const canCost = ctx.has("cost.read");
    const defs = await ctx.q<DefRow>("SELECT id, code, name, mission, inputs, outputs, limits, tool_allowlist, prompt_version, model, cost_limit_minor::text AS cost_limit_minor, time_limit_s, status, eval_status, version, paused_from, paused_reason, updated_at FROM agent_definitions ORDER BY code");
    const stats = await ctx.q<{ agent_code: string; status: string; n: number }>("SELECT agent_code, status, count(*)::int AS n FROM agent_runs WHERE project_id = $1 GROUP BY agent_code, status", [p.id]);
    const last = await ctx.q<{ id: string; agent_code: string; mission: string; status: string; created_at: Date; finished_at: Date | null; stop_reason: string | null }>("SELECT DISTINCT ON (agent_code) id, agent_code, mission, status, created_at, finished_at, stop_reason FROM agent_runs WHERE project_id = $1 ORDER BY agent_code, created_at DESC", [p.id]);
    const stateOf = (d: DefRow) => {
      if (d.status === "paused") return "paused";
      if (d.status === "regression_required") return "regression_required";
      const s = stats.filter((x) => x.agent_code === d.code);
      if (s.some((x) => ["running", "queued"].includes(x.status) && x.n > 0)) return "running";
      const l = last.find((x) => x.agent_code === d.code);
      if (l?.status === "needs_review") return "waiting_review";
      return "idle";
    };
    const agents = defs.map((d) => ({
      ...d,
      updated_at: iso(d.updated_at),
      cost_limit_minor: canCost ? d.cost_limit_minor : null,
      estimated_run_cost_minor: canCost ? String(AGENT_COST_ESTIMATE[d.code] ?? 0) : null,
      state: stateOf(d),
      runs: Object.fromEntries(stats.filter((x) => x.agent_code === d.code).map((x) => [x.status, x.n])),
      last_run: (() => { const l = last.find((x) => x.agent_code === d.code); return l ? { ...l, created_at: iso(l.created_at), finished_at: iso(l.finished_at) } : null; })(),
      launchable: d.code !== "A10" && d.status !== "paused",
      launch_blocked_reason: d.code === "A10" ? "A10 Publisher chỉ chạy qua action gateway với changeset đã duyệt, không khởi chạy tay" : d.status === "paused" ? "Agent đang tạm dừng" : null
    }));

    // DAG công việc do A01 lập (work_items + work_dependencies của dự án)
    const items = await ctx.q<{ id: string; title: string; kind: string; role: string; state: string; agent_code: string | null; owner_user_id: string | null; due_date: string | null; blocked_reason: string | null; estimate_hours: number; sprint: string | null; priority: number }>("SELECT id, title, kind, role, state, agent_code, owner_user_id, due_date::text AS due_date, blocked_reason, estimate_hours::float8 AS estimate_hours, sprint, priority FROM work_items WHERE project_id = $1 AND state <> 'cancelled' ORDER BY priority, due_date NULLS LAST, id", [p.id]);
    const ids = new Set(items.map((i) => i.id));
    const edges = (await ctx.q<{ from_id: string; to_id: string }>("SELECT from_id, to_id FROM work_dependencies")).filter((e) => ids.has(e.from_id) && ids.has(e.to_id)).map((e) => ({ from: e.from_id, to: e.to_id }));
    const cycle = findCycle(edges);
    const order = cycle ? [] : topoOrder(items.map((i) => i.id), edges);
    const owners = await userNames(ctx, items.map((i) => i.owner_user_id));
    const depth: Record<string, number> = {};
    for (const id of order) depth[id] = Math.max(0, ...edges.filter((e) => e.to === id).map((e) => (depth[e.from] ?? 0) + 1));
    const orch = (await ctx.q<{ id: string; mission: string; status: string; output: { summary?: string; evidence_refs?: { snapshot_id: string }[]; missing_inputs?: string[] } | null; finished_at: Date | null }>("SELECT id, mission, status, output, finished_at FROM agent_runs WHERE project_id = $1 AND agent_code = 'A01' ORDER BY created_at DESC LIMIT 1", [p.id]))[0] ?? null;

    let budget = null;
    if (canCost) {
      const month = ctx.nowIso().slice(0, 7);
      const b = (await ctx.q<{ id: string; cap_minor: string; settled_minor: string; reserved_minor: string; forecast_minor: string | null; forecast_confidence: string | null; currency: string }>("SELECT id, cap_minor::text AS cap_minor, settled_minor::text AS settled_minor, reserved_minor::text AS reserved_minor, forecast_minor::text AS forecast_minor, forecast_confidence, currency FROM budgets WHERE project_id = $1 AND category = 'llm' AND period_month = $2", [p.id, month]))[0];
      if (b) budget = { ...b, month, available_minor: available({ cap_minor: BigInt(b.cap_minor), settled_minor: BigInt(b.settled_minor), reserved_minor: BigInt(b.reserved_minor) }).toString(), note: "Đã settle (thực chi) tách khỏi phần đang giữ chỗ; không gộp reserved vào actual" };
    }
    const counts = { running: agents.filter((a) => a.state === "running").length, waiting_review: agents.filter((a) => a.state === "waiting_review").length, idle: agents.filter((a) => a.state === "idle").length, paused: agents.filter((a) => a.state === "paused").length, regression_required: agents.filter((a) => a.state === "regression_required").length };
    const sites = await ctx.sites();
    return sendOk(reply, {
      agents,
      counts,
      pipeline: { ...PIPELINE, states: Object.fromEntries(agents.map((a) => [a.code, a.state])) },
      dag: { orchestrator_run: orch ? { ...orch, finished_at: iso(orch.finished_at) } : null, nodes: items.map((i) => ({ ...i, owner_name: i.owner_user_id ? owners[i.owner_user_id] : null, depth: depth[i.id] ?? 0 })), edges, order, cycle },
      budget,
      sites: sites.map((s) => ({ id: s.id, domain: s.domain })),
      can: { run: ctx.has("agent.run"), manage: canManageAgents(ctx), view_cost: canCost }
    }, ctx.meta({ warnings: ["Agent không tự nâng quyền, ngân sách hay phạm vi dữ liệu; retrieval bên ngoài không sửa system policy"] }));
  });

  app.get("/api/v1/agent-runs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("agent.read");
    const p = ctx.requireProject();
    const code = qstr(req.query, "agent_code");
    const status = qstr(req.query, "status");
    const canCost = ctx.has("cost.read");
    const rows = await ctx.q<{ id: string; site_id: string | null; agent_code: string; mission: string; status: string; provider: string; model: string | null; prompt_version: string | null; cost_estimated_minor: string; cost_actual_minor: string | null; currency: string; tokens_in: number | null; tokens_out: number | null; stop_reason: string | null; validation_errors: unknown[]; created_by: string; created_at: Date; started_at: Date | null; finished_at: Date | null; parent_run_id: string | null; output: { evidence_refs?: unknown[] } | null }>(
      "SELECT id, site_id, agent_code, mission, status, provider, model, prompt_version, cost_estimated_minor::text AS cost_estimated_minor, cost_actual_minor::text AS cost_actual_minor, currency, tokens_in, tokens_out, stop_reason, validation_errors, created_by, created_at, started_at, finished_at, parent_run_id, output FROM agent_runs WHERE project_id = $1 AND ($2::text IS NULL OR agent_code = $2) AND ($3::text IS NULL OR status = $3) ORDER BY created_at DESC",
      [p.id, code, status]
    );
    const names = await userNames(ctx, rows.map((r) => r.created_by));
    const items = rows.map(({ output, ...r }) => ({
      ...r,
      cost_estimated_minor: canCost ? r.cost_estimated_minor : null,
      cost_actual_minor: canCost ? r.cost_actual_minor : null,
      created_at: iso(r.created_at), started_at: iso(r.started_at), finished_at: iso(r.finished_at),
      created_by_name: names[r.created_by] ?? r.created_by,
      evidence_count: Array.isArray(output?.evidence_refs) ? output!.evidence_refs!.length : 0,
      cancellable: r.status === "queued"
    }));
    const pg = pageOf(items, qstr(req.query, "cursor", 400) ?? undefined, qint(req.query, "limit", 20), `${p.id}:agent-runs:${JSON.stringify({ code, status })}`);
    return sendOk(reply, pg.items, ctx.meta({ warnings: canCost ? [] : ["Chi phí run được ẩn (cần quyền cost.read)"] }), { page: pg.page });
  });

  /** Tạm dừng/tiếp tục agent definition. Agent đang cần hồi quy khi tiếp tục quay về "cần hồi quy", không thành active. */
  app.patch("/api/v1/agents/:code", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /agents/:code", async () => {
      const ctx = req.ctx;
      ctx.require("agent.read");
      if (!canManageAgents(ctx)) throw new DomainError("FORBIDDEN_SCOPE", "Cần quyền duyệt policy hoặc vai trò Owner để tạm dừng/tiếp tục agent", { context: { missing_permission: "policy.approve" } });
      const code = (req.params as { code: string }).code;
      const body = z.strictObject({ status: z.enum(["active", "paused"]), expected_version: z.number().int().min(0), reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const d = (await ctx.q<{ id: string; code: string; status: string; version: number; paused_from: string | null; name: string }>("SELECT id, code, status, version, paused_from, name FROM agent_definitions WHERE code = $1", [code]))[0];
      if (!d) throw new DomainError("NOT_FOUND");
      assertVersion(d.version, body.expected_version, "Agent");
      let next: string;
      if (body.status === "paused") {
        if (d.status === "paused") throw new DomainError("CONFLICT", "Agent đã tạm dừng");
        next = "paused";
      } else {
        if (d.status !== "paused") throw new DomainError("CONFLICT", d.status === "regression_required" ? "Agent cần chạy lại bộ hồi quy trước khi bật; không bật tay" : "Agent đang hoạt động");
        next = d.paused_from === "regression_required" ? "regression_required" : "active";
      }
      await ctx.tx(async (q) => {
        await q.query("UPDATE agent_definitions SET status = $2, paused_from = CASE WHEN $2 = 'paused' THEN $3 ELSE NULL END, paused_reason = CASE WHEN $2 = 'paused' THEN $4 ELSE NULL END, updated_at = $5, version = version + 1 WHERE id = $1", [d.id, next, d.status, body.reason, ctx.nowIso()]);
        await ctx.audit(q, { action: next === "paused" ? "agent.pause" : "agent.resume", object_type: "agent_definition", object_id: d.code, summary: `${d.code} ${d.name}: ${d.status} → ${next}. Lý do: ${body.reason}`, before: { status: d.status }, after: { status: next } });
      });
      return { status: 200, body: { data: { code: d.code, status: next, version: d.version + 1, note: next === "paused" ? "Run mới bị chặn; run đang chạy kết thúc bình thường; không gỡ kết quả đã có" : next === "regression_required" ? "Agent quay về trạng thái cần chạy hồi quy trước khi dùng" : null }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Huỷ run còn trong hàng đợi (cancellation token): worker bỏ qua run không còn queued. */
  app.post("/api/v1/agent-runs/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /agent-runs/:id/cancel", async () => {
      const ctx = req.ctx;
      ctx.require("agent.run");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const run = (await ctx.q<{ id: string; status: string; agent_code: string }>("SELECT id, status, agent_code FROM agent_runs WHERE id = $1 AND project_id = $2", [id, p.id]))[0];
      if (!run) throw new DomainError("NOT_FOUND");
      if (run.status !== "queued") throw new DomainError("CONFLICT", run.status === "running" ? "Run đang chạy: chờ kết thúc ở bước kiểm tra tiếp theo, không huỷ giữa chừng" : `Run đã ở trạng thái ${run.status}`);
      await ctx.tx(async (q) => {
        await q.query("UPDATE agent_runs SET status = 'cancelled', stop_reason = $2, finished_at = $3 WHERE id = $1 AND status = 'queued'", [id, `Huỷ bởi người dùng: ${body.reason}`, ctx.nowIso()]);
        await q.query("UPDATE jobs SET state = 'cancelled', last_error = $3, updated_at = $4 WHERE tenant_id = $1 AND queue = 'agent' AND state = 'queued' AND payload->>'run_id' = $2", [ctx.tenant.id, id, "Huỷ theo yêu cầu người dùng", ctx.nowIso()]);
        await ctx.audit(q, { action: "agent.run_cancelled", object_type: "agent_run", object_id: id, summary: `Huỷ run ${run.agent_code}: ${body.reason}` });
      });
      return { status: 200, body: { data: { id, status: "cancelled" }, meta: ctx.meta() } };
    }, { required: true })
  );
}
