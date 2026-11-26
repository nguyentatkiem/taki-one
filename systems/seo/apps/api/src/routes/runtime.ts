/**
 * API khởi chạy tác vụ dài (202 + job): crawl, đồng bộ nguồn, agent run; dừng/mở tự động hoá (kill switch).
 * Crawl kiểm tra scope SSRF ngay khi nhận seed (T061-T066) và lần nữa ở worker cho từng URL/redirect.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zCrawlInput } from "@taki/contracts";
import { checkUrl, newId, isSelfEscalation } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { enqueueJob } from "@taki/runtime";
import type { ServerDeps } from "../server";
import { iso, sendOk } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { assertVersion } from "../lib/scope";

const AGENT_COST: Record<string, number> = { A01: 80_000, A02: 60_000, A03: 120_000, A04: 90_000, A05: 50_000, A06: 150_000, A07: 250_000, A08: 60_000, A09: 70_000, A10: 20_000, A11: 80_000, A12: 60_000 };

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ---------- Crawl ----------
  app.post("/api/v1/crawl-runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /crawl-runs", async () => {
      const ctx = req.ctx;
      ctx.require("technical.run");
      const p = ctx.requireProject();
      const body = zCrawlInput.parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const hosts = body.allowed_hosts.map((h) => h.toLowerCase());
      const outside = hosts.filter((h) => !site.allowed_hosts.includes(h));
      if (outside.length) throw new DomainError("SCOPE_UNSAFE", `Host ngoài phạm vi đã xác minh của site: ${outside.join(", ")}`);
      for (const s of body.seeds) {
        const g = checkUrl(s, { allowedHosts: hosts });
        if (!g.ok) {
          await ctx.tx((q) => ctx.audit(q, { action: "crawl.seed_blocked", object_type: "site", object_id: site.id, summary: `Chặn seed: ${g.reason}`, after: { seed: s } }));
          throw new DomainError("SCOPE_UNSAFE", g.reason, { context: { seed: s } });
        }
      }
      const fetcher = ctx.config.appMode === "live" && ctx.config.live.crawl ? "http" : "fixture";
      const id = newId("crw");
      const out = await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO crawl_runs (id, tenant_id, project_id, site_id, mode, fetcher, seeds, allowed_hosts, excluded_paths, max_urls, max_depth, requests_per_second, render_budget, state, created_by, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,5,$11,$12,'planned',$13,$14,1)`,
          [id, ctx.tenant.id, p.id, site.id, body.mode, fetcher, body.seeds, hosts, body.excluded_paths ?? [], body.max_urls, body.requests_per_second, body.render_budget ?? 0, ctx.user.id, ctx.nowIso()]
        );
        const job = body.mode === "execute" ? await enqueueJob(q, { tenant_id: ctx.tenant.id, project_id: p.id, queue: "crawl", kind: "crawl.run", payload: { crawl_run_id: id }, dedupe_key: `crawl:${id}`, correlation_id: ctx.traceId, run_after: ctx.nowIso(), created_by: ctx.user.id }) : null;
        if (job) await q.query("UPDATE crawl_runs SET job_id = $2 WHERE id = $1", [id, job.id]);
        await ctx.audit(q, { action: "crawl.create", object_type: "crawl_run", object_id: id, summary: `Tạo lần crawl ${body.mode} tối đa ${body.max_urls} URL (${fetcher === "fixture" ? "site minh hoạ" : "HTTP thật"})` });
        return job;
      });
      return { status: out ? 202 : 201, body: { data: { id, job_id: out?.id ?? null, status_url: out ? `/api/v1/jobs/${out.id}` : null, state: "planned", fetcher }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  for (const action of ["pause", "resume", "cancel"] as const) {
    app.post(`/api/v1/crawl-runs/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /crawl-runs/:id/${action}`, async () => {
        const ctx = req.ctx;
        ctx.require("technical.run");
        const id = (req.params as { id: string }).id;
        const run = (await ctx.q<{ id: string; state: string; project_id: string }>("SELECT id, state, project_id FROM crawl_runs WHERE id = $1", [id]))[0];
        if (!run || run.project_id !== ctx.requireProject().id) throw new DomainError("NOT_FOUND");
        const map: Record<string, [string[], string]> = { pause: [["running"], "pausing"], resume: [["paused"], "running"], cancel: [["planned", "running", "pausing", "paused"], "cancelled"] };
        const [from, to] = map[action];
        if (!from.includes(run.state)) throw new DomainError("CONFLICT", `Không thể ${action} khi đang ${run.state}`);
        await ctx.tx(async (q) => {
          await q.query("UPDATE crawl_runs SET state = $2, finished_at = CASE WHEN $2 = 'cancelled' THEN $3::timestamptz ELSE finished_at END, version = version + 1 WHERE id = $1", [id, to, ctx.nowIso()]);
          if (action === "resume") await enqueueJob(q, { tenant_id: ctx.tenant.id, project_id: run.project_id, queue: "crawl", kind: "crawl.run", payload: { crawl_run_id: id }, dedupe_key: `crawl:${id}:resume:${ctx.nowIso()}`, correlation_id: ctx.traceId, run_after: ctx.nowIso() });
          await ctx.audit(q, { action: `crawl.${action}`, object_type: "crawl_run", object_id: id, summary: `Crawl: ${run.state} → ${to}${action === "cancel" ? " (giữ observation đã thu)" : ""}` });
        });
        return { status: 200, body: { data: { id, state: to }, meta: ctx.meta() } };
      }, { required: true })
    );
  }

  // ---------- Đồng bộ nguồn ----------
  app.post("/api/v1/sync-jobs", async (req, reply) =>
    withIdempotency(req, reply, "POST /sync-jobs", async () => {
      const ctx = req.ctx;
      ctx.require("connection.sync");
      const p = ctx.requireProject();
      const body = z.strictObject({ connection_id: z.string().min(1), partition_key: z.string().min(3).max(80).optional(), simulate_rate_limit: z.boolean().optional() }).parse(req.body ?? {});
      const conn = (await ctx.q<{ id: string; provider: string; project_id: string; data_through: string | null }>("SELECT id, provider, project_id, data_through::text FROM connections WHERE id = $1", [body.connection_id]))[0];
      if (!conn || conn.project_id !== p.id) throw new DomainError("NOT_FOUND");
      const id = newId("syn");
      const partition = body.partition_key ?? `property/${ctx.nowIso().slice(0, 7)}`;
      const job = await ctx.tx(async (q) => {
        await q.query("INSERT INTO sync_jobs (id, tenant_id, connection_id, source, partition_key, state, checkpoint, created_at) VALUES ($1,$2,$3,$4,$5,'queued','{}'::jsonb,$6)", [id, ctx.tenant.id, conn.id, conn.provider, partition, ctx.nowIso()]);
        const j = await enqueueJob(q, { tenant_id: ctx.tenant.id, project_id: p.id, queue: "sync", kind: "sync.run", payload: { sync_job_id: id, simulate_rate_limit: body.simulate_rate_limit ?? false }, dedupe_key: `sync:${id}`, correlation_id: ctx.traceId, run_after: ctx.nowIso(), created_by: ctx.user.id });
        await q.query("UPDATE sync_jobs SET job_id = $2 WHERE id = $1", [id, j.id]);
        await ctx.audit(q, { action: "sync.request", object_type: "connection", object_id: conn.id, summary: `Yêu cầu đồng bộ ${conn.provider} partition ${partition}` });
        return j;
      });
      return { status: 202, body: { data: { sync_job_id: id, job_id: job.id, status_url: `/api/v1/jobs/${job.id}`, state: "queued" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- Agent ----------
  app.post("/api/v1/agent-runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /agent-runs", async () => {
      const ctx = req.ctx;
      ctx.require("agent.run");
      const p = ctx.requireProject();
      const body = z.strictObject({ agent_code: z.enum(["A01", "A02", "A03", "A04", "A05", "A06", "A07", "A08", "A09", "A10", "A11", "A12"]), mission: z.string().min(5).max(500), site_id: z.string().optional(), input_snapshot_ids: z.array(z.string()).max(20).optional(), facts: z.record(z.string(), z.unknown()).optional(), terms: z.string().max(200).optional() }).parse(req.body ?? {});
      if (body.agent_code === "A10") throw new DomainError("POLICY_REJECTED", "A10 Publisher chỉ chạy qua action gateway với changeset đã duyệt, không khởi chạy tay");
      const site = body.site_id ? await ctx.site(body.site_id) : await ctx.pickSite(null);
      const def = (await ctx.q<{ tool_allowlist: string[]; status: string }>("SELECT tool_allowlist, status FROM agent_definitions WHERE code = $1", [body.agent_code]))[0];
      if (!def) throw new DomainError("NOT_FOUND");
      if (def.status === "paused") throw new DomainError("POLICY_REJECTED", "Agent đang tạm dừng");
      const id = newId("run");
      const job = await ctx.tx(async (q) => {
        await q.query("INSERT INTO agent_runs (id, tenant_id, project_id, site_id, agent_code, mission, input_snapshot_ids, input_hash, tool_allowlist, status, provider, cost_estimated_minor, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued',$10,$11,$12,$13)", [id, ctx.tenant.id, p.id, site.id, body.agent_code, body.mission, JSON.stringify(body.input_snapshot_ids ?? []), `sha256:${sha256(JSON.stringify(body))}`, def.tool_allowlist, ctx.config.aiProvider, AGENT_COST[body.agent_code], ctx.user.id, ctx.nowIso()]);
        const j = await enqueueJob(q, { tenant_id: ctx.tenant.id, project_id: p.id, queue: "agent", kind: "agent.run", payload: { run_id: id, facts: body.facts ?? {}, terms: body.terms ?? null }, dedupe_key: `agent:${id}`, correlation_id: ctx.traceId, run_after: ctx.nowIso(), created_by: ctx.user.id });
        await ctx.audit(q, { action: "agent.run_requested", object_type: "agent_run", object_id: id, summary: `${body.agent_code}: ${body.mission}` });
        return j;
      });
      return { status: 202, body: { data: { run_id: id, job_id: job.id, status_url: `/api/v1/jobs/${job.id}`, state: "queued" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/agent-runs/:id/trace", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("agent.read");
    const id = (req.params as { id: string }).id;
    const run = (await ctx.q("SELECT * FROM agent_runs WHERE id = $1 AND project_id = $2", [id, ctx.requireProject().id]))[0];
    if (!run) throw new DomainError("NOT_FOUND");
    const tools = await ctx.q("SELECT id, seq, tool, input_redacted, output_summary, allowed, denied_reason, duration_ms, created_at FROM tool_calls WHERE run_id = $1 ORDER BY seq", [id]);
    const canCost = ctx.has("cost.read");
    return sendOk(reply, { ...run, cost_estimated_minor: canCost ? run.cost_estimated_minor : null, cost_actual_minor: canCost ? run.cost_actual_minor : null, created_at: iso(run.created_at), started_at: iso(run.started_at), finished_at: iso(run.finished_at), tool_calls: tools.map((t: any) => ({ ...t, created_at: iso(t.created_at) })) }, ctx.meta());
  });

  // ---------- Kill switch ----------
  app.post("/api/v1/automation/freeze", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/freeze", async () => {
      const ctx = req.ctx;
      ctx.require("automation.freeze");
      const p = ctx.requireProject();
      const body = z.strictObject({ scope_type: z.enum(["tenant", "project", "site"]), scope_id: z.string().optional(), reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const scopeId = body.scope_type === "tenant" ? ctx.tenant.id : body.scope_type === "project" ? p.id : (await ctx.site(body.scope_id ?? "")).id;
      if (body.scope_type === "tenant" && !ctx.roles.includes("owner")) throw new DomainError("FORBIDDEN_SCOPE", "Chỉ Owner dừng toàn tenant");
      const id = newId("frz");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO automation_freezes (id, tenant_id, scope_type, scope_id, reason, frozen_by, frozen_at, active) VALUES ($1,$2,$3,$4,$5,$6,$7,true)", [id, ctx.tenant.id, body.scope_type, scopeId, body.reason, ctx.user.id, ctx.nowIso()]);
        const held = await q.query("SELECT count(*)::int AS n FROM action_commands a JOIN changesets c ON c.id = a.changeset_id WHERE a.state = 'queued' AND (c.project_id = $1 OR $2 = 'tenant')", [p.id, body.scope_type]);
        await ctx.audit(q, { action: "automation.freeze", object_type: body.scope_type, object_id: scopeId, summary: `Dừng tự động hoá (${body.scope_type}): ${body.reason}. ${held.rows[0].n} lệnh đang chờ sẽ không ghi remote. Bài đã đăng không bị gỡ.` });
        await ctx.outbox(q, { aggregate_type: "automation_freeze", aggregate_id: id, type: "AutomationFrozen", payload: { scope_type: body.scope_type, scope_id: scopeId } });
      });
      return { status: 201, body: { data: { id, scope_type: body.scope_type, scope_id: scopeId, active: true, note: "Freeze chặn job mới và điểm ghi tiếp theo; không gỡ bài đã đăng; lệnh unknown vẫn được đối soát" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/automation/unfreeze", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/unfreeze", async () => {
      const ctx = req.ctx;
      ctx.require("automation.unfreeze");
      const body = z.strictObject({ freeze_id: z.string().min(1), reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const f = (await ctx.q<{ id: string; frozen_by: string; active: boolean }>("SELECT id, frozen_by, active FROM automation_freezes WHERE id = $1", [body.freeze_id]))[0];
      if (!f || !f.active) throw new DomainError("NOT_FOUND");
      await ctx.tx(async (q) => {
        await q.query("UPDATE automation_freezes SET active = false, lifted_by = $2, lifted_at = $3, lift_reason = $4 WHERE id = $1", [f.id, ctx.user.id, ctx.nowIso(), body.reason]);
        await ctx.audit(q, { action: "automation.unfreeze", object_type: "automation_freeze", object_id: f.id, summary: `Mở lại tự động hoá: ${body.reason}` });
      });
      return { status: 200, body: { data: { id: f.id, active: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/automation/freezes", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const rows = await ctx.q("SELECT id, scope_type, scope_id, reason, frozen_by, frozen_at, active, lifted_by, lifted_at, lift_reason FROM automation_freezes ORDER BY frozen_at DESC LIMIT 50");
    return sendOk(reply, rows.map((r: any) => ({ ...r, frozen_at: iso(r.frozen_at), lifted_at: iso(r.lifted_at) })), ctx.meta());
  });

  /** Kiểm tra đề xuất policy của agent có tự nâng quyền không (dùng ở S38). */
  app.post("/api/v1/policies/escalation-check", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("policy.read");
    const body = z.strictObject({ actor_type: z.enum(["user", "agent"]), changes: z.array(z.object({ field: z.string(), from: z.unknown(), to: z.unknown() })) }).parse(req.body ?? {});
    return sendOk(reply, { violations: isSelfEscalation(body as never) }, ctx.meta());
  });

  void assertVersion;
}
