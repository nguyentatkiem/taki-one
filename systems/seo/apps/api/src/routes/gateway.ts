/**
 * API action gateway (S19 và mọi màn tạo thay đổi remote): changeset, preflight, approval theo hash, command,
 * đối soát. Mọi mutation bắt buộc Idempotency-Key. Client không gửi được risk hay hash để hạ kiểm tra.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zApprovalInput } from "@taki/contracts";
import { evaluateApprovals, requirementFor } from "@taki/domain";
import { cmsFor, collectRemoteFacts, createChangeset, decideChangeset, enqueueJob, loadApprovals, loadChangeset, recomputeHash, requestExecute, runPreflight, type RuntimeDeps } from "@taki/runtime";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, sendOk } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { actorOf, gatewayCtx } from "../lib/scope";

export function runtimeDeps(ctx: Ctx): RuntimeDeps {
  return { db: ctx.db, clock: ctx.clock, workerId: "api", appMode: ctx.config.appMode, live: ctx.config.live, aiProvider: ctx.config.aiProvider };
}

const zCreate = z.strictObject({
  site_id: z.string().min(1),
  operation: z.enum(["content.create", "content.update", "content.schedule", "links.patch", "schema.patch", "redirect.patch", "robots.patch", "canonical.patch"]),
  title: z.string().min(3).max(300),
  target_ids: z.array(z.string().min(1)).min(1).max(500),
  scope_urls: z.array(z.string().url()).max(500),
  content_id: z.string().optional(),
  content_revision_id: z.string().optional(),
  base_remote_hash: z.string().max(200).optional(),
  before_snapshot: z.record(z.string(), z.unknown()).optional(),
  after_payload: z.record(z.string(), z.unknown()),
  mode: z.enum(["preview", "execute", "canary"]).optional(),
  sitewide: z.boolean().optional(),
  template_wide: z.boolean().optional()
});

async function changesetView(ctx: Ctx, id: string) {
  const c = await ctx.tx((q) => loadChangeset(q, id));
  if (!c || c.project_id !== ctx.requireProject().id) throw new DomainError("NOT_FOUND");
  const approvals = await ctx.tx((q) => loadApprovals(q, id));
  const currentHash = recomputeHash(c);
  const req = requirementFor(c.risk, { twoPersonForCritical: ctx.tenant.two_person_rule });
  const ev = evaluateApprovals({ tenant_id: ctx.tenant.id, changeset_id: c.id, current_hash: currentHash, creator_id: c.created_by, now: ctx.nowIso(), requirement: req, approvals });
  const commands = await ctx.q("SELECT id, operation, target_id, state, attempts, max_attempts, remote_marker, remote_id, last_error, outcome, verification, idempotency_key, created_at, updated_at FROM action_commands WHERE changeset_id = $1 ORDER BY created_at", [id]);
  const attempts = commands.length ? await ctx.q("SELECT id, command_id, attempt_no, kind, outcome, remote_id, detail, request_trace, started_at, finished_at FROM publish_attempts WHERE command_id = ANY($1) ORDER BY started_at, attempt_no", [commands.map((x: any) => x.id)]) : [];
  const users = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [[c.created_by, ...approvals.map((a) => a.reviewer_id)]]);
  const name = (id2: string) => users.rows.find((u) => u.id === id2)?.name ?? id2;
  const content = c.content_id ? (await ctx.q("SELECT id, title, slug, target_url, state, author_display, current_revision_id, approved_revision_id, published_revision_id, last_verified_at FROM content_items WHERE id = $1", [c.content_id]))[0] ?? null : null;
  const audit = await ctx.q("SELECT id, actor_name, actor_type, action, summary, occurred_at FROM audit_events WHERE object_id = ANY($1) ORDER BY occurred_at", [[c.id, ...commands.map((x: any) => x.id)]]);
  return {
    ...c,
    hash_ok: currentHash === c.payload_hash,
    created_by_name: name(c.created_by),
    approvals: approvals.map((a) => ({ ...a, reviewer_name: name(a.reviewer_id), matches_current: a.payload_hash === currentHash })),
    approval_requirement: req,
    approval_evaluation: ev,
    commands: commands.map((x: any) => ({ ...x, created_at: iso(x.created_at), updated_at: iso(x.updated_at) })),
    attempts: attempts.map((a: any) => ({ ...a, started_at: iso(a.started_at), finished_at: iso(a.finished_at) })),
    content: content ? { ...content, last_verified_at: iso((content as any).last_verified_at) } : null,
    audit: audit.map((a: any) => ({ ...a, occurred_at: iso(a.occurred_at) })),
    can: { approve: ctx.has("publish.approve") && ev.ok === false && c.status === "awaiting_approval", execute: ctx.has("publish.execute") && c.status === "approved", preflight: ctx.has("publish.request") }
  };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/changesets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("publish.read");
    const p = ctx.requireProject();
    const qs = req.query as { status?: string; site_id?: string };
    const rows = await ctx.q("SELECT c.id, c.site_id, c.operation, c.title, c.risk, c.status, c.content_id, c.created_by, c.created_by_type, c.created_at, c.updated_at, c.scope_urls, (SELECT state FROM action_commands a WHERE a.changeset_id = c.id ORDER BY created_at DESC LIMIT 1) AS command_state FROM changesets c WHERE c.project_id = $1 AND ($2::text IS NULL OR c.status = $2) AND ($3::text IS NULL OR c.site_id = $3) ORDER BY c.updated_at DESC", [p.id, qs.status ?? null, qs.site_id ?? null]);
    return sendOk(reply, rows.map((r: any) => ({ ...r, created_at: iso(r.created_at), updated_at: iso(r.updated_at) })), ctx.meta());
  });

  app.get("/api/v1/changesets/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("publish.read");
    return sendOk(reply, await changesetView(ctx, (req.params as { id: string }).id), ctx.meta());
  });

  app.post("/api/v1/changesets", async (req, reply) =>
    withIdempotency(req, reply, "POST /changesets", async () => {
      const ctx = req.ctx;
      ctx.require("publish.request");
      const body = zCreate.parse(req.body ?? {});
      await ctx.site(body.site_id);
      const c = await ctx.tx((q) => createChangeset(q, gatewayCtx(ctx), actorOf(ctx), { ...body, content_id: body.content_id ?? null, content_revision_id: body.content_revision_id ?? null, base_remote_hash: body.base_remote_hash ?? null, before_snapshot: body.before_snapshot ?? null }));
      return { status: 201, body: { data: c, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/changesets/:id/preflight", async (req, reply) =>
    withIdempotency(req, reply, "POST /changesets/:id/preflight", async () => {
      const ctx = req.ctx;
      ctx.require("publish.request");
      const id = (req.params as { id: string }).id;
      const c = await ctx.tx((q) => loadChangeset(q, id));
      if (!c || c.project_id !== ctx.requireProject().id) throw new DomainError("NOT_FOUND");
      const cms = await cmsFor(runtimeDeps(ctx), c.site_id, ctx.tenant.id);
      const res = c.content_id ? (await ctx.q<{ remote_id: string }>("SELECT r.remote_id FROM content_items i JOIN cms_resources r ON r.id = i.cms_resource_id WHERE i.id = $1", [c.content_id]))[0] : null;
      const facts = await collectRemoteFacts(cms, c, res?.remote_id ?? null);
      const out = await ctx.tx((q) => runPreflight(q, gatewayCtx(ctx), actorOf(ctx), id, facts));
      return { status: 200, body: { data: { checks: out.checks, blocked: out.blocked, status: out.changeset.status, version: out.changeset.version }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/approvals", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals", async () => {
      const ctx = req.ctx;
      ctx.require("publish.approve");
      const body = zApprovalInput.parse(req.body ?? {});
      const c = await ctx.tx((q) => loadChangeset(q, body.changeset_id));
      if (!c || c.project_id !== ctx.requireProject().id) throw new DomainError("NOT_FOUND");
      const out = await ctx.tx((q) => decideChangeset(q, gatewayCtx(ctx), actorOf(ctx), body));
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/commands", async (req, reply) =>
    withIdempotency(req, reply, "POST /commands", async () => {
      const ctx = req.ctx;
      ctx.require("publish.execute");
      const body = z.strictObject({ changeset_id: z.string().min(1) }).parse(req.body ?? {});
      const c = await ctx.tx((q) => loadChangeset(q, body.changeset_id));
      if (!c || c.project_id !== ctx.requireProject().id) throw new DomainError("NOT_FOUND");
      const out = await ctx.tx((q) => requestExecute(q, gatewayCtx(ctx), actorOf(ctx), body.changeset_id));
      return { status: 202, body: { data: { ...out, status_url: `/api/v1/jobs/${out.job_id}` }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/commands/:id/reconcile", async (req, reply) =>
    withIdempotency(req, reply, "POST /commands/:id/reconcile", async () => {
      const ctx = req.ctx;
      ctx.require("publish.execute");
      const id = (req.params as { id: string }).id;
      const cmd = (await ctx.q<{ id: string; state: string; changeset_id: string; attempts: number }>("SELECT a.id, a.state, a.changeset_id, a.attempts FROM action_commands a JOIN changesets c ON c.id = a.changeset_id WHERE a.id = $1 AND c.project_id = $2", [id, ctx.requireProject().id]))[0];
      if (!cmd) throw new DomainError("NOT_FOUND");
      if (!["unknown", "reconciling", "manual_review"].includes(cmd.state)) throw new DomainError("CONFLICT", `Lệnh đang ${cmd.state}: chỉ đối soát lệnh chưa rõ kết quả`);
      if (cmd.state === "manual_review") throw new DomainError("CONFLICT", "Lệnh đã chuyển người xử lý; mở changeset để quyết định");
      const job = await ctx.tx((q) => enqueueJob(q, { tenant_id: ctx.tenant.id, project_id: ctx.requireProject().id, queue: "publish", kind: "publish.reconcile", payload: { command_id: id }, dedupe_key: `reconcile:${id}:manual:${cmd.attempts}:${ctx.nowIso().slice(0, 16)}`, correlation_id: ctx.traceId, run_after: ctx.nowIso(), priority: 1, created_by: ctx.user.id }));
      await ctx.tx((q) => ctx.audit(q, { action: "command.reconcile_requested", object_type: "action_command", object_id: id, summary: "Yêu cầu đối soát ngay" }));
      return { status: 202, body: { data: { job_id: job.id, status_url: `/api/v1/jobs/${job.id}`, state: "queued" }, meta: ctx.meta() } };
    }, { required: true })
  );
}
