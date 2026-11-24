/**
 * Route lõi dùng chung: job, luồng sự kiện (SSE) cho nhân viên và cổng đối tác, tra cứu nhân viên, danh mục tham chiếu, thông báo, badge,
 * tiếp nhận sự kiện nguồn có chữ ký (POST /api/v1/source-events), sandbox sự kiện nguồn cho demo, mô phỏng kết nối, webhook.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import * as E from "@taki/contracts";
import { DomainError, ROLES } from "@taki/contracts";
import { fold, newId } from "@taki/domain";
import { iso, sendOk } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { membersLite } from "../lib/common";
import { registerWebhookRoutes } from "../lib/webhook";
import { acceptSourceEvent, processInbox, verifyProducer, zSourceEvent } from "../lib/source-events";
import { realtime } from "../realtime";
import type { ServerDeps } from "../server";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerWebhookRoutes(app, deps);

  app.get("/api/v1/jobs/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const r = await ctx.db.system.query<{ id: string; tenant_id: string; queue: string; kind: string; state: string; attempts: number; last_error: string | null; result: unknown; created_by: string | null; created_at: Date; updated_at: Date }>("SELECT id, tenant_id, queue, kind, state, attempts, last_error, result, created_by, created_at, updated_at FROM jobs WHERE id = $1", [id]);
    const j = r.rows[0];
    if (!j || j.tenant_id !== ctx.tenant.id) throw new DomainError("NOT_FOUND");
    if (j.created_by && j.created_by !== ctx.member.id && !ctx.has("audit.read") && !ctx.has("admin.ops")) throw new DomainError("NOT_FOUND");
    return sendOk(reply, { id: j.id, queue: j.queue, kind: j.kind, state: j.state, attempts: j.attempts, error: j.last_error, result: j.result, created_at: iso(j.created_at), updated_at: iso(j.updated_at), done: ["done", "failed", "dead", "cancelled", "invalid_scope", "blocked"].includes(j.state) }, ctx.meta({ as_of: iso(j.updated_at) }));
  });

  /** Luồng sự kiện (SSE): chỉ mang id + loại; client tải lại bản ghi qua API (quyền kiểm tra lại). */
  const stream = async (req: FastifyRequest, reply: FastifyReply) => {
    const ctx = req.ctx;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write(`retry: 3000\n`);
    res.write(`event: ready\ndata: ${JSON.stringify({ member_id: ctx.member.id, at: ctx.nowIso() })}\n\n`);
    const unsub = realtime.subscribe(ctx.tenant.id, ctx.member.id, (e) => res.write(`event: ${e.type}\ndata: ${JSON.stringify({ ...e.data, at: e.at })}\n\n`));
    const ping = setInterval(() => res.write(`: ping ${Date.now()}\n\n`), 20_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      unsub();
    });
  };
  app.get("/api/v1/stream", stream);
  app.get("/api/v1/portal/stream", stream);

  app.get("/api/v1/members/lookup", async (req, reply) => {
    const ctx = req.ctx;
    const { ids } = z.object({ ids: z.string().max(4000) }).parse(req.query ?? {});
    const map = await membersLite(ctx, ids.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200));
    return sendOk(reply, [...map.values()], ctx.meta());
  });

  /** Bộ chọn nhân viên (người xử lý, người duyệt). Chỉ thành viên loại employee; role= lọc theo vai trò. */
  app.get("/api/v1/members/picker", async (req, reply) => {
    const ctx = req.ctx;
    const { q, role, org } = z.object({ q: z.string().max(100).optional(), role: z.string().max(40).optional(), org: z.string().max(60).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = "m.status = 'active' AND m.kind = 'employee'";
    if (q?.trim()) {
      params.push(`%${fold(q)}%`);
      where += ` AND m.search_text LIKE $${params.length}`;
    }
    if (role) {
      params.push(role);
      where += ` AND EXISTS (SELECT 1 FROM memberships ms WHERE ms.member_id = m.id AND ms.status = 'active' AND $${params.length} = ANY(ms.roles))`;
    }
    if (org) {
      params.push(org);
      where += ` AND m.org_unit_id = $${params.length}`;
    }
    const rows = await ctx.q<{ id: string }>(`SELECT m.id FROM members m WHERE ${where} ORDER BY m.display_name LIMIT 30`, params);
    const map = await membersLite(ctx, rows.map((r) => r.id));
    return sendOk(reply, rows.map((r) => map.get(r.id)).filter(Boolean), ctx.meta());
  });

  /** Danh mục tham chiếu: nhãn trạng thái, vai trò, kết nối, chương trình, kỳ. */
  app.get("/api/v1/reference", async (req, reply) => {
    const ctx = req.ctx;
    const programs = await ctx.q("SELECT id, code, name, state FROM programs ORDER BY code");
    const periods = await ctx.q("SELECT code, state, starts_on::text, ends_on::text FROM periods ORDER BY code DESC");
    const integrations = (await ctx.q<{ kind: string; name: string; status: string; sandbox_enabled: boolean; last_success_at: Date | null }>("SELECT kind, name, status, sandbox_enabled, last_success_at FROM integrations ORDER BY kind")).map((i) => ({ ...i, last_success_at: iso(i.last_success_at), status_label: E.CONNECTOR_STATUS[i.status]?.label ?? i.status }));
    return sendOk(reply, {
      labels: { PARTNER_KIND: E.PARTNER_KIND, PARTNER_STATUS: E.PARTNER_STATUS, APPLICATION_STATE: E.APPLICATION_STATE, MEMBERSHIP_STATE: E.MEMBERSHIP_STATE, POLICY_STATE: E.POLICY_STATE, PROGRAM_STATE: E.PROGRAM_STATE, ATTRIBUTION_STATE: E.ATTRIBUTION_STATE, ATTRIBUTION_RULE: E.ATTRIBUTION_RULE, COMMISSION_STATE: E.COMMISSION_STATE, LEDGER_TYPE: E.LEDGER_TYPE, BUCKET: E.BUCKET, LEAD_STATE: E.LEAD_STATE, PERIOD_STATE: E.PERIOD_STATE, STATEMENT_STATE: E.STATEMENT_STATE, DISPUTE_STATE: E.DISPUTE_STATE, DISPUTE_CATEGORY: E.DISPUTE_CATEGORY, BATCH_STATE: E.BATCH_STATE, PAYOUT_LINE_STATE: E.PAYOUT_LINE_STATE, PROFILE_STATE: E.PROFILE_STATE, RISK_STATE: E.RISK_STATE, ASSET_STATE: E.ASSET_STATE, LINK_STATE: E.LINK_STATE, SOURCE_EVENT_STATUS: E.SOURCE_EVENT_STATUS },
      programs,
      periods,
      integrations,
      roles: Object.entries(ROLES).map(([k, r]) => ({ key: k, label: r.label, description: r.description })),
      today: ctx.today(),
      timezone: ctx.setting("business_timezone", ctx.tenant.timezone)
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  const listNotifications = async (req: FastifyRequest, reply: FastifyReply) => {
    const ctx = req.ctx;
    const { unread } = z.object({ unread: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    const rows = await ctx.q(`SELECT id, category, kind, title, body, link, priority, read_at, created_at FROM notifications WHERE member_id = $1 ${unread === "1" ? "AND read_at IS NULL" : ""} ORDER BY created_at DESC LIMIT 50`, [ctx.member.id]);
    return sendOk(reply, rows.map((r: any) => ({ ...r, read_at: iso(r.read_at), created_at: iso(r.created_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  };
  app.get("/api/v1/notifications", listNotifications);
  app.get("/api/v1/portal/notifications", listNotifications);
  const readNotifications = (route: string) => async (req: FastifyRequest, reply: FastifyReply) =>
    withIdempotency(req, reply, route, async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ ids: z.array(z.string().max(80)).max(200).optional(), all: z.boolean().optional() }).parse(req.body ?? {});
      if (body.all) await ctx.q("UPDATE notifications SET read_at = $2 WHERE member_id = $1 AND read_at IS NULL", [ctx.member.id, ctx.nowIso()]);
      else if (body.ids?.length) await ctx.q("UPDATE notifications SET read_at = $3 WHERE member_id = $1 AND id = ANY($2) AND read_at IS NULL", [ctx.member.id, body.ids, ctx.nowIso()]);
      ctx.emit({ to: [ctx.member.id], type: "badge.changed", data: {} });
      return { status: 200, body: { data: { ok: true }, meta: ctx.meta() } };
    });
  app.post("/api/v1/notifications/read", readNotifications("POST /notifications/read"));
  app.post("/api/v1/portal/notifications/read", readNotifications("POST /portal/notifications/read"));

  /** Số đếm cho thanh điều hướng: chỉ bản ghi trong quyền người xem. */
  app.get("/api/v1/badges", async (req, reply) => {
    const ctx = req.ctx;
    const n = async (sql: string, params: unknown[] = []) => Number((await ctx.q<{ n: number }>(sql, params))[0]?.n ?? 0);
    const ntf = await n("SELECT count(*)::int AS n FROM notifications WHERE member_id = $1 AND read_at IS NULL", [ctx.member.id]);
    const applications = ctx.has("application.review") ? await n("SELECT count(*)::int AS n FROM partner_applications WHERE state = 'submitted'") : 0;
    const approvals = ctx.has("payout.approve") || ctx.has("policy.approve") || ctx.has("adjustment.approve") ? await n("SELECT count(*)::int AS n FROM approvals WHERE state = 'pending' AND maker_member_id <> $1", [ctx.member.id]) : 0;
    const disputes = ctx.has("dispute.read") ? await n("SELECT count(*)::int AS n FROM disputes WHERE state IN ('open','investigating')") : 0;
    const leadCases = ctx.has("lead.review") ? await n("SELECT count(*)::int AS n FROM lead_cases WHERE state = 'open'") : 0;
    const risk = ctx.has("risk.read") ? await n("SELECT count(*)::int AS n FROM risk_cases WHERE state IN ('open','investigating')") : 0;
    const exceptions = ctx.has("ledger.read") ? await n("SELECT count(*)::int AS n FROM commission_exceptions WHERE state = 'open'") : 0;
    return sendOk(reply, { notifications: ntf, applications_pending: applications, approvals_pending: approvals, disputes_open: disputes, lead_cases_open: leadCases, risk_open: risk, exceptions_open: exceptions }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ------------------------------------------------------------ sự kiện nguồn (App 05/CRM) có chữ ký producer

  /** POST /source-events (api_contract SourceEvent): chữ ký HMAC trên raw body; tenant từ producer mapping; 202 received, xử lý nền. */
  app.post("/api/v1/source-events", async (req, reply) => {
    const producer = String(req.headers["x-source-producer"] ?? "");
    const account = String(req.headers["x-source-account"] ?? "");
    const raw = req.rawBody ?? "";
    const v = verifyProducer(deps.config.webhookSecrets[producer], raw, req.headers["x-source-signature"] as string | undefined, Math.floor(deps.clock.now().getTime() / 1000));
    if (!v.ok) return reply.status(401).type("application/problem+json").send({ code: "AUTH_REQUIRED", detail: "Chữ ký nguồn không hợp lệ hoặc quá hạn", retryable: false });
    const map = (await deps.db.system.query<{ tenant_id: string; status: string }>("SELECT tenant_id, status FROM provider_accounts WHERE provider = $1 AND merchant_account = $2", [producer, account])).rows[0];
    if (!map || map.status !== "active") return reply.status(403).type("application/problem+json").send({ code: "SCOPE_DENIED", detail: "Producer chưa được ánh xạ doanh nghiệp", retryable: false });
    const key = req.headers["idempotency-key"];
    const env = zSourceEvent.parse(req.body ?? {});
    if (typeof key !== "string" || key !== env.event_id) return reply.status(422).send({ code: "VALIDATION_FAILED", detail: "Idempotency-Key phải bằng event_id", retryable: false });
    const r = await acceptSourceEvent(deps.db, deps.clock, map.tenant_id, producer, env);
    return reply.status(202).send({ data: { id: r.inbox_id, state: r.status, duplicate: r.duplicate, as_of: deps.clock.nowIso() } });
  });

  /** Sandbox (demo): người có quyền đẩy sự kiện mô phỏng vào inbox của doanh nghiệp mình (không chữ ký, tenant từ phiên). */
  app.post("/api/v1/sandbox/source-events", async (req, reply) =>
    withIdempotency(req, reply, "POST /sandbox/source-events", async () => {
      const ctx = req.ctx;
      ctx.requireAny("source.ingest", "admin.integrations");
      if (ctx.config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "Sandbox sự kiện chỉ có ở chế độ demo");
      const body = zSourceEvent.omit({ tenant_id: true }).extend({ process_now: z.boolean().optional() }).parse(req.body ?? {});
      const { process_now, ...rest } = body;
      const r = await acceptSourceEvent(ctx.db, ctx.clock, ctx.tenant.id, "app05", { ...rest, tenant_id: ctx.tenant.id });
      let processed: unknown = null;
      if (process_now && !r.duplicate) processed = await processInbox(ctx.db, ctx.clock, ctx.tenant.id, r.inbox_id);
      await ctx.tx((q) => ctx.audit(q, { action: "source_event.sandbox", object_type: "source_event", object_id: body.event_id, summary: `Đẩy sự kiện mô phỏng ${body.event_type} ${body.aggregate_id} v${body.aggregate_version}` }));
      return { status: 202, body: { data: { id: r.inbox_id, state: r.status, duplicate: r.duplicate, processed }, meta: ctx.meta() } };
    })
  );

  /** Danh sách inbox sự kiện nguồn (M32): trạng thái, chờ predecessor, lỗi. */
  app.get("/api/v1/source-events/inbox", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.integrations", "source.ingest", "audit.read");
    const rows = await ctx.q("SELECT id, event_id, producer, event_type, aggregate_id, aggregate_version, status, result, error, occurred_at, received_at, processed_at, attempts FROM source_event_inbox ORDER BY received_at DESC LIMIT 100");
    return sendOk(reply, rows.map((r: any) => ({ ...r, occurred_at: iso(r.occurred_at), received_at: iso(r.received_at), processed_at: iso(r.processed_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Xử lý lại (replay có quyền): cùng business key nên không phát sinh tiền trùng. */
  app.post("/api/v1/source-events/:id/replay", async (req, reply) =>
    withIdempotency(req, reply, "POST /source-events/:id/replay", async () => {
      const ctx = req.ctx;
      ctx.requireAny("admin.ops", "source.ingest");
      const { id } = req.params as { id: string };
      const row = (await ctx.q<{ id: string; status: string }>("SELECT id, status FROM source_event_inbox WHERE id = $1 OR event_id = $1", [id]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      const r = await processInbox(ctx.db, ctx.clock, ctx.tenant.id, row.id);
      await ctx.tx((q) => ctx.audit(q, { action: "source_event.replay", object_type: "source_event", object_id: row.id, summary: `Xử lý lại sự kiện (kết quả ${r.status})` }));
      return { status: 200, body: { data: { id: row.id, previous_status: row.status, ...r }, meta: ctx.meta() } };
    })
  );

  // ------------------------------------------------------------ mô phỏng kết nối (chỉ demo; quản trị kỹ thuật)

  app.post("/api/v1/integrations/:kind/simulate", async (req, reply) =>
    withIdempotency(req, reply, "POST /integrations/:kind/simulate", async () => {
      const ctx = req.ctx;
      ctx.require("admin.integrations");
      if (ctx.config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chỉ có ở chế độ demo");
      const { kind } = req.params as { kind: string };
      const body = z.strictObject({ operation: z.string().min(2).max(60), mode: z.enum(["ok", "timeout_after_commit", "timeout_before_commit", "error", "timeout_after_commit_always", "timeout_before_commit_always", "error_always"]) }).parse(req.body ?? {});
      const row = (await ctx.q<{ id: string; simulate: Record<string, string> }>("SELECT id, simulate FROM integrations WHERE kind = $1", [kind]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      const next = { ...(row.simulate ?? {}), [body.operation]: body.mode };
      if (body.mode === "ok") delete next[body.operation];
      await ctx.tx(async (q) => {
        await q.query("UPDATE integrations SET simulate = $2, updated_at = $3, version = version + 1 WHERE id = $1", [row.id, JSON.stringify(next), ctx.nowIso()]);
        await ctx.audit(q, { action: "integration.simulate_set", object_type: "integration", object_id: row.id, summary: `Đặt mô phỏng ${kind}.${body.operation} = ${body.mode}` });
      });
      return { status: 200, body: { data: { kind, simulate: next }, meta: ctx.meta() } };
    })
  );

  void newId;
}
