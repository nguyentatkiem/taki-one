/**
 * S39 Cảnh báo và vận hành hệ thống: cảnh báo (lọc, xác nhận/xử lý/tạm hoãn có lý do), sự cố (severity, owner,
 * timeline, phạm vi), hàng đợi job (bảng hệ thống: luôn lọc tenant + project, lỗi đã redact), dead letter phát lại có
 * dry-run (không ghi gì), audit log (lọc + xuất CSV chống formula injection), sức khoẻ nguồn dữ liệu, backlog trước khi
 * mở lại tự động hoá. Kill switch dùng API freeze/unfreeze có sẵn ở runtime.ts.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { freshnessOf, newId, toCsv } from "@taki/domain";
import { redact } from "@taki/domain/hash";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { todayLocal } from "../../lib/metrics";
import { assertVersion } from "../../lib/scope";
import { qint, qstr, requireOperator, userNames } from "./g6-common";

const SEV_ORDER = "CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END";

function redactJson(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  try {
    return JSON.parse(redact(JSON.stringify(v)));
  } catch {
    return null;
  }
}

async function activeMembers(ctx: Ctx, projectId: string) {
  const mem = await ctx.q<{ user_id: string; roles: string[]; project_ids: string[] | null; project_roles: Record<string, string[]> }>("SELECT user_id, roles, project_ids, project_roles FROM memberships WHERE status = 'active'");
  const eligible = mem.filter((m) => (!m.project_ids || m.project_ids.includes(projectId)) && !(m.project_roles?.[projectId] ?? m.roles).every((r) => ["client_viewer", "ai_service", "writer", "subject_expert"].includes(r)));
  const names = await userNames(ctx, eligible.map((m) => m.user_id));
  return eligible.map((m) => ({ id: m.user_id, name: names[m.user_id] ?? m.user_id, roles: m.project_roles?.[projectId] ?? m.roles }));
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/operations/summary", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const p = ctx.requireProject();
    const since = new Date(ctx.now().getTime() - 86_400_000).toISOString();
    const alerts = await ctx.q<{ severity: string; n: number }>("SELECT severity, count(*)::int AS n FROM alerts WHERE project_id = $1 AND status = 'open' GROUP BY severity", [p.id]);
    const jobs = (await ctx.db.system.query<{ state: string; n: number }>("SELECT state, count(*)::int AS n FROM jobs WHERE tenant_id = $1 AND project_id = $2 AND updated_at >= $3 GROUP BY state", [ctx.tenant.id, p.id, since])).rows;
    const backlog = (await ctx.db.system.query<{ queue: string; n: number }>("SELECT queue, count(*)::int AS n FROM jobs WHERE tenant_id = $1 AND project_id = $2 AND state IN ('queued','running') GROUP BY queue", [ctx.tenant.id, p.id])).rows;
    const commands = await ctx.q<{ id: string; changeset_id: string; title: string; operation: string; state: string; attempts: number; last_error: string | null; updated_at: Date; site_id: string }>("SELECT a.id, a.changeset_id, c.title, a.operation, a.state, a.attempts, a.last_error, a.updated_at, a.site_id FROM action_commands a JOIN changesets c ON c.id = a.changeset_id WHERE c.project_id = $1 AND a.state IN ('unknown','reconciling','partial','manual_review','queued','executing') ORDER BY a.updated_at DESC", [p.id]);
    const freezes = await ctx.q<{ id: string; scope_type: string; scope_id: string; reason: string; frozen_by: string; frozen_at: Date }>("SELECT id, scope_type, scope_id, reason, frozen_by, frozen_at FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'project' AND scope_id = $1) OR (scope_type = 'site' AND scope_id IN (SELECT id FROM sites WHERE project_id = $1))) ORDER BY frozen_at DESC", [p.id]);
    const agents = await ctx.q<{ status: string; n: number }>("SELECT status, count(*)::int AS n FROM agent_definitions GROUP BY status");
    const sites = await ctx.sites();
    const conns = await ctx.q<{ id: string; site_id: string | null; provider: string; label: string; status: string; last_error: string | null; data_through: string | null; expected_lag_days: number; completeness: string; last_sync_at: Date | null }>("SELECT id, site_id, provider, label, status, last_error, data_through::text AS data_through, expected_lag_days, completeness, last_sync_at FROM connections WHERE project_id = $1 ORDER BY provider, label", [p.id]);
    const today = todayLocal(ctx);
    // Độ mới theo từng kết nối (không gộp các property cùng provider); nguồn không có ngày dữ liệu → không áp dụng
    const health = conns.map((c) => {
      const freshness = ["expired", "revoked", "error"].includes(c.status) ? "stale" : c.status !== "connected" ? "unknown" : c.data_through ? freshnessOf(c.data_through, today, c.expected_lag_days) : "not_applicable";
      return { id: c.id, provider: c.provider, label: c.label, status: c.status, data_through: c.data_through, freshness, last_sync_at: iso(c.last_sync_at), completeness: c.completeness, last_error: c.last_error ? redact(c.last_error) : null };
    });
    const names = await userNames(ctx, freezes.map((f) => f.frozen_by));
    const totalAgents = agents.reduce((a, x) => a + x.n, 0);
    return sendOk(reply, {
      alerts_open: Object.fromEntries(alerts.map((a) => [a.severity, a.n])),
      alerts_open_total: alerts.reduce((a, x) => a + x.n, 0),
      jobs_24h: Object.fromEntries(jobs.map((j) => [j.state, j.n])),
      backlog: { jobs: Object.fromEntries(backlog.map((b) => [b.queue, b.n])), commands_waiting: commands.filter((c) => c.state === "queued").length },
      reconcile: commands.map((c) => ({ ...c, last_error: c.last_error ? redact(c.last_error) : null, updated_at: iso(c.updated_at), retry_allowed: false, retry_blocked_reason: ["unknown", "reconciling", "partial"].includes(c.state) ? "Lệnh chưa rõ kết quả: phải đối soát marker trên CMS trước, không gửi lại mù" : null })),
      freezes: freezes.map((f) => ({ ...f, frozen_at: iso(f.frozen_at), frozen_by_name: names[f.frozen_by] ?? f.frozen_by })),
      automation: { frozen: freezes.length > 0, agents_active: agents.find((a) => a.status === "active")?.n ?? 0, agents_total: totalAgents },
      sources: health,
      sites: sites.map((s) => ({ id: s.id, domain: s.domain })),
      can: { operate: ctx.has("automation.freeze"), freeze: ctx.has("automation.freeze"), unfreeze: ctx.has("automation.unfreeze"), freeze_tenant: ctx.roles.includes("owner"), reconcile: ctx.has("publish.execute"), audit: ctx.has("audit.read") },
      notes: ["Dừng tự động hoá chặn job mới và điểm ghi tiếp theo; không gỡ bài đã đăng", "Lệnh unknown vẫn được đối soát khi đang dừng; không retry trước khi đối soát"]
    }, ctx.meta({ warnings: health.filter((h) => h.freshness === "stale").map((h) => `${h.label}: dữ liệu cũ hoặc token hết hạn`) }));
  });

  // ---------- Cảnh báo ----------
  app.get("/api/v1/alerts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const p = ctx.requireProject();
    const severity = qstr(req.query, "severity");
    const kind = qstr(req.query, "kind");
    const status = qstr(req.query, "status");
    const siteId = qstr(req.query, "site_id");
    if (siteId) await ctx.site(siteId);
    const rows = await ctx.q<{ id: string; site_id: string | null; kind: string; severity: string; title: string; detail: string | null; source: string; status: string; owner_user_id: string | null; evidence: unknown; link: string | null; first_seen: Date; last_seen: Date; resolved_at: Date | null; acknowledged_by: string | null; acknowledged_at: Date | null; snoozed_until: Date | null; status_reason: string | null; version: number }>(
      `SELECT id, site_id, kind, severity, title, detail, source, status, owner_user_id, evidence, link, first_seen, last_seen, resolved_at, acknowledged_by, acknowledged_at, snoozed_until, status_reason, version FROM alerts WHERE project_id = $1 AND ($2::text IS NULL OR severity = $2) AND ($3::text IS NULL OR kind = $3) AND ($4::text IS NULL OR status = $4) AND ($5::text IS NULL OR site_id = $5) ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 WHEN 'snoozed' THEN 2 ELSE 3 END, ${SEV_ORDER}, last_seen DESC`,
      [p.id, severity, kind, status, siteId]
    );
    const kinds = await ctx.q<{ kind: string; n: number }>("SELECT kind, count(*)::int AS n FROM alerts WHERE project_id = $1 GROUP BY kind ORDER BY kind", [p.id]);
    const names = await userNames(ctx, rows.flatMap((r) => [r.owner_user_id, r.acknowledged_by]));
    const items = rows.map((r) => ({ ...r, evidence: redactJson(r.evidence), first_seen: iso(r.first_seen), last_seen: iso(r.last_seen), resolved_at: iso(r.resolved_at), acknowledged_at: iso(r.acknowledged_at), snoozed_until: iso(r.snoozed_until), owner_name: r.owner_user_id ? names[r.owner_user_id] : null, acknowledged_by_name: r.acknowledged_by ? names[r.acknowledged_by] : null }));
    return sendOk(reply, { items, kinds, can: { operate: ctx.has("automation.freeze") } }, ctx.meta());
  });

  for (const action of ["ack", "resolve", "snooze"] as const) {
    app.post(`/api/v1/alerts/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /alerts/:id/${action}`, async () => {
        const ctx = req.ctx;
        requireOperator(ctx);
        const p = ctx.requireProject();
        const body = z.strictObject({ expected_version: z.number().int().min(0), reason: z.string().trim().min(5, "Cần ghi lý do tối thiểu 5 ký tự").max(1000), until: z.string().datetime({ offset: true }).optional() }).parse(req.body ?? {});
        const id = (req.params as { id: string }).id;
        const a = (await ctx.q<{ id: string; status: string; version: number; title: string }>("SELECT id, status, version, title FROM alerts WHERE id = $1 AND project_id = $2", [id, p.id]))[0];
        if (!a) throw new DomainError("NOT_FOUND");
        assertVersion(a.version, body.expected_version, "Cảnh báo");
        const allowed: Record<string, string[]> = { ack: ["open", "snoozed"], resolve: ["open", "acknowledged", "snoozed"], snooze: ["open", "acknowledged"] };
        if (!allowed[action].includes(a.status)) throw new DomainError("CONFLICT", `Không thể ${action === "ack" ? "xác nhận" : action === "resolve" ? "đánh dấu đã xử lý" : "tạm hoãn"} cảnh báo đang ở trạng thái ${a.status}`);
        let until: string | null = null;
        if (action === "snooze") {
          if (!body.until) throw new DomainError("VALIDATION_FAILED", "Cần thời điểm hết tạm hoãn", { fieldErrors: { until: "Bắt buộc" } });
          const t = Date.parse(body.until);
          const now = ctx.now().getTime();
          if (t <= now || t > now + 7 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Chỉ tạm hoãn trong tối đa 7 ngày tới", { fieldErrors: { until: "Ngoài khoảng cho phép" } });
          until = new Date(t).toISOString();
        }
        const next = action === "ack" ? "acknowledged" : action === "resolve" ? "resolved" : "snoozed";
        await ctx.tx(async (q) => {
          await q.query(
            `UPDATE alerts SET status = $2, status_reason = $3, version = version + 1,
               acknowledged_by = CASE WHEN $2 = 'acknowledged' THEN $4 ELSE acknowledged_by END,
               acknowledged_at = CASE WHEN $2 = 'acknowledged' THEN $5::timestamptz ELSE acknowledged_at END,
               resolved_at = CASE WHEN $2 = 'resolved' THEN $5::timestamptz ELSE resolved_at END,
               snoozed_until = CASE WHEN $2 = 'snoozed' THEN $6::timestamptz ELSE NULL END,
               owner_user_id = COALESCE(owner_user_id, $4)
             WHERE id = $1`,
            [id, next, body.reason, ctx.user.id, ctx.nowIso(), until]
          );
          await ctx.audit(q, { action: `alert.${action}`, object_type: "alert", object_id: id, summary: `${a.title}: ${a.status} → ${next}. ${body.reason}${action === "ack" ? " (xác nhận không giải quyết lỗi gốc)" : ""}`, before: { status: a.status }, after: { status: next, snoozed_until: until } });
        });
        return { status: 200, body: { data: { id, status: next, version: a.version + 1, snoozed_until: until }, meta: ctx.meta() } };
      }, { required: true })
    );
  }

  // ---------- Sự cố ----------
  app.get("/api/v1/incidents", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const p = ctx.requireProject();
    const rows = await ctx.q<{ id: string; severity: string; title: string; status: string; owner_user_id: string | null; affected_scope: Record<string, unknown>; timeline: { at: string; note: string; actor?: string }[]; opened_at: Date; resolved_at: Date | null; version: number }>("SELECT id, severity, title, status, owner_user_id, affected_scope, timeline, opened_at, resolved_at, version FROM incidents WHERE project_id = $1 ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'mitigated' THEN 1 ELSE 2 END, opened_at DESC", [p.id]);
    const names = await userNames(ctx, rows.map((r) => r.owner_user_id));
    return sendOk(reply, { items: rows.map((r) => ({ ...r, owner_name: r.owner_user_id ? names[r.owner_user_id] : null, opened_at: iso(r.opened_at), resolved_at: iso(r.resolved_at) })), assignees: await activeMembers(ctx, p.id), can: { operate: ctx.has("automation.freeze") } }, ctx.meta());
  });

  app.post("/api/v1/incidents/:id/update", async (req, reply) =>
    withIdempotency(req, reply, "POST /incidents/:id/update", async () => {
      const ctx = req.ctx;
      requireOperator(ctx);
      const p = ctx.requireProject();
      const body = z.strictObject({ expected_version: z.number().int().min(0), owner_user_id: z.string().min(1).max(80).optional(), status: z.enum(["open", "mitigated", "resolved"]).optional(), note: z.string().trim().min(5, "Ghi chú tối thiểu 5 ký tự").max(1000) }).parse(req.body ?? {});
      const id = (req.params as { id: string }).id;
      const inc = (await ctx.q<{ id: string; status: string; owner_user_id: string | null; version: number; title: string; timeline: unknown[] }>("SELECT id, status, owner_user_id, version, title, timeline FROM incidents WHERE id = $1 AND project_id = $2", [id, p.id]))[0];
      if (!inc) throw new DomainError("NOT_FOUND");
      assertVersion(inc.version, body.expected_version, "Sự cố");
      if (body.owner_user_id && !(await activeMembers(ctx, p.id)).some((m) => m.id === body.owner_user_id)) throw new DomainError("VALIDATION_FAILED", "Người được giao phải là thành viên đang hoạt động có quyền trên dự án", { fieldErrors: { owner_user_id: "Không hợp lệ" } });
      const order = ["open", "mitigated", "resolved"];
      if (body.status && inc.status === "resolved" && body.status !== "resolved") throw new DomainError("CONFLICT", "Sự cố đã đóng; mở sự cố mới nếu tái diễn");
      if (body.status && order.indexOf(body.status) < order.indexOf(inc.status)) throw new DomainError("CONFLICT", `Không chuyển ngược từ ${inc.status} sang ${body.status}`);
      const names = await userNames(ctx, [body.owner_user_id]);
      const entry = { at: ctx.nowIso(), note: `${body.owner_user_id ? `Giao ${names[body.owner_user_id]}. ` : ""}${body.status && body.status !== inc.status ? `Trạng thái ${inc.status} → ${body.status}. ` : ""}${body.note}`, actor: ctx.user.name };
      await ctx.tx(async (q) => {
        await q.query("UPDATE incidents SET owner_user_id = COALESCE($2, owner_user_id), status = COALESCE($3, status), resolved_at = CASE WHEN $3 = 'resolved' THEN $4::timestamptz ELSE resolved_at END, timeline = timeline || $5::jsonb, version = version + 1 WHERE id = $1", [id, body.owner_user_id ?? null, body.status ?? null, ctx.nowIso(), JSON.stringify([entry])]);
        await ctx.audit(q, { action: "incident.update", object_type: "incident", object_id: id, summary: `${inc.title}: ${entry.note}`, before: { status: inc.status, owner_user_id: inc.owner_user_id }, after: { status: body.status ?? inc.status, owner_user_id: body.owner_user_id ?? inc.owner_user_id } });
      });
      return { status: 200, body: { data: { id, version: inc.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- Hàng đợi job (bảng hệ thống: luôn lọc tenant + project) ----------
  app.get("/api/v1/jobs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const p = ctx.requireProject();
    const queue = qstr(req.query, "queue");
    const state = qstr(req.query, "state");
    const rows = (await ctx.db.system.query<{ id: string; queue: string; kind: string; state: string; priority: number; attempts: number; max_attempts: number; run_after: Date; lease_owner: string | null; lease_until: Date | null; fence_token: string; retry_class: string | null; last_error: string | null; payload: Record<string, unknown>; correlation_id: string; created_by: string | null; created_at: Date; updated_at: Date }>(
      "SELECT id, queue, kind, state, priority, attempts, max_attempts, run_after, lease_owner, lease_until, fence_token::text AS fence_token, retry_class, last_error, payload, correlation_id, created_by, created_at, updated_at FROM jobs WHERE tenant_id = $1 AND project_id = $2 AND ($3::text IS NULL OR queue = $3) AND ($4::text IS NULL OR state = $4) ORDER BY updated_at DESC, id",
      [ctx.tenant.id, p.id, queue, state]
    )).rows;
    const counts = (await ctx.db.system.query<{ queue: string; state: string; n: number }>("SELECT queue, state, count(*)::int AS n FROM jobs WHERE tenant_id = $1 AND project_id = $2 GROUP BY queue, state", [ctx.tenant.id, p.id])).rows;
    const now = ctx.now().getTime();
    const items = rows.map((j) => ({
      id: j.id, queue: j.queue, kind: j.kind, state: j.state, priority: j.priority, attempts: j.attempts, max_attempts: j.max_attempts,
      run_after: iso(j.run_after), lease_owner: j.lease_owner, lease_until: iso(j.lease_until), lease_expired: j.lease_until ? new Date(j.lease_until).getTime() < now : null, fence_token: Number(j.fence_token),
      retry_class: j.retry_class, last_error: j.last_error ? redact(j.last_error) : null, payload: redactJson(j.payload), correlation_id: j.correlation_id, created_at: iso(j.created_at), updated_at: iso(j.updated_at)
    }));
    const pg = pageOf(items, qstr(req.query, "cursor", 400) ?? undefined, qint(req.query, "limit", 25), `${p.id}:jobs:${JSON.stringify({ queue, state })}`);
    return sendOk(reply, { items: pg.items, counts }, ctx.meta(), { page: pg.page });
  });

  // ---------- Dead letter ----------
  app.get("/api/v1/dead-letters", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const p = ctx.requireProject();
    const rows = (await ctx.db.system.query<{ id: string; source: string; error_class: string; redacted_payload: Record<string, unknown>; created_at: Date; replayed_at: Date | null; replayed_by: string | null; replay_job_id: string | null; replay_reason: string | null }>("SELECT id, source, error_class, redacted_payload, created_at, replayed_at, replayed_by, replay_job_id, replay_reason FROM dead_letters WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 100", [ctx.tenant.id])).rows;
    // Dead letter không có project_id: chỉ hiện dòng có job gốc thuộc dự án hiện tại (hoặc không còn job gốc)
    const jobIds = rows.map((r) => String(r.redacted_payload?.job_id ?? "")).filter(Boolean);
    const jobs = jobIds.length ? (await ctx.db.system.query<{ id: string; project_id: string | null }>("SELECT id, project_id FROM jobs WHERE tenant_id = $1 AND id = ANY($2)", [ctx.tenant.id, jobIds])).rows : [];
    const names = await userNames(ctx, rows.map((r) => r.replayed_by));
    const items = rows.filter((r) => {
      const j = jobs.find((x) => x.id === r.redacted_payload?.job_id);
      return !j || j.project_id === p.id;
    }).map((r) => ({ ...r, redacted_payload: redactJson(r.redacted_payload), created_at: iso(r.created_at), replayed_at: iso(r.replayed_at), replayed_by_name: r.replayed_by ? names[r.replayed_by] : null }));
    return sendOk(reply, { items, can: { replay: ctx.has("automation.freeze") } }, ctx.meta());
  });

  /** Phát lại dead letter. dry_run = true: chỉ kiểm tra, KHÔNG ghi gì (kể cả idempotency key và audit). */
  app.post("/api/v1/dead-letters/:id/replay", async (req, reply) => {
    const ctx = req.ctx;
    requireOperator(ctx);
    const p = ctx.requireProject();
    const body = z.strictObject({ dry_run: z.boolean(), reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
    const id = (req.params as { id: string }).id;
    const plan = async () => {
      const dl = (await ctx.db.system.query<{ id: string; tenant_id: string; source: string; error_class: string; redacted_payload: Record<string, unknown>; replayed_at: Date | null; replay_job_id: string | null }>("SELECT id, tenant_id, source, error_class, redacted_payload, replayed_at, replay_job_id FROM dead_letters WHERE id = $1 AND tenant_id = $2", [id, ctx.tenant.id])).rows[0];
      if (!dl) throw new DomainError("NOT_FOUND");
      const jobId = String(dl.redacted_payload?.job_id ?? "");
      const src = jobId ? (await ctx.db.system.query<{ id: string; project_id: string | null; queue: string; kind: string; payload: Record<string, unknown>; state: string }>("SELECT id, project_id, queue, kind, payload, state FROM jobs WHERE id = $1 AND tenant_id = $2", [jobId, ctx.tenant.id])).rows[0] : undefined;
      if (src && src.project_id !== p.id) throw new DomainError("NOT_FOUND");
      const blockers: string[] = [];
      const warnings: string[] = [];
      if (dl.replayed_at) blockers.push(`Đã phát lại trước đó (job ${dl.replay_job_id ?? "không rõ"})`);
      if (!src) blockers.push("Không còn job gốc để dựng lại lệnh");
      const commandId = String(src?.payload?.command_id ?? dl.redacted_payload?.command_id ?? "");
      if (commandId) {
        const cmd = (await ctx.q<{ state: string }>("SELECT a.state FROM action_commands a JOIN changesets c ON c.id = a.changeset_id WHERE a.id = $1 AND c.project_id = $2", [commandId, p.id]))[0];
        if (cmd && ["unknown", "reconciling", "partial", "manual_review"].includes(cmd.state)) blockers.push(`Lệnh ${commandId} đang ${cmd.state}: phải đối soát trước, không gửi lại mù`);
        if (cmd && cmd.state === "succeeded") blockers.push(`Lệnh ${commandId} đã thành công: phát lại sẽ ghi trùng`);
      }
      const frozen = await ctx.isFrozen(null);
      if (frozen.frozen && src && src.queue !== "sync") blockers.push(`Tự động hoá đang dừng: ${frozen.reason}`);
      else if (frozen.frozen) warnings.push("Đang dừng tự động hoá: job đồng bộ chỉ đọc nguồn, không ghi website");
      if (src?.queue === "sync") warnings.push("Đồng bộ idempotent theo checksum: phát lại cùng partition không tạo revision trùng");
      return { dl, src, blockers, warnings, would_create: src && !blockers.length ? { queue: src.queue, kind: src.kind, payload: redactJson(src.payload), dedupe_key: `replay:${dl.id}` } : null };
    };
    if (body.dry_run) {
      const out = await plan();
      return sendOk(reply, { id, dry_run: true, allowed: out.blockers.length === 0, blockers: out.blockers, warnings: out.warnings, would_create: out.would_create, source: out.dl.source, error_class: out.dl.error_class, note: "Chạy thử: không ghi job, không đổi dead letter, không ghi audit" }, ctx.meta());
    }
    return withIdempotency(req, reply, "POST /dead-letters/:id/replay", async () => {
      if (!body.reason || body.reason.length < 5) throw new DomainError("VALIDATION_FAILED", "Cần lý do phát lại tối thiểu 5 ký tự", { fieldErrors: { reason: "Bắt buộc" } });
      const out = await plan();
      if (out.blockers.length) throw new DomainError("CONFLICT", out.blockers.join("; "), { context: { blockers: out.blockers } });
      const src = out.src!;
      const jobId = newId("job");
      await ctx.tx(async (q) => {
        const ins = await q.query<{ id: string }>("INSERT INTO jobs (id, tenant_id, project_id, queue, kind, payload, dedupe_key, state, priority, attempts, max_attempts, run_after, fence_token, correlation_id, created_by, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'queued',5,0,5,$8,0,$9,$10,$8,$8) ON CONFLICT (queue, dedupe_key) DO NOTHING RETURNING id", [jobId, ctx.tenant.id, p.id, src.queue, src.kind, JSON.stringify(src.payload ?? {}), `replay:${out.dl.id}`, ctx.nowIso(), ctx.traceId, ctx.user.id]);
        if (!ins.rows.length) throw new DomainError("CONFLICT", "Dead letter này đã được phát lại");
        const upd = await q.query("UPDATE dead_letters SET replayed_at = $3, replayed_by = $4, replay_job_id = $5, replay_reason = $6 WHERE id = $1 AND tenant_id = $2 AND replayed_at IS NULL RETURNING id", [out.dl.id, ctx.tenant.id, ctx.nowIso(), ctx.user.id, jobId, body.reason]);
        if (!upd.rows.length) throw new DomainError("CONFLICT", "Dead letter này đã được phát lại");
        await ctx.audit(q, { action: "dead_letter.replay", object_type: "dead_letter", object_id: out.dl.id, summary: `Phát lại ${out.dl.source} thành job ${jobId}: ${body.reason}` });
      });
      return { status: 202, body: { data: { id: out.dl.id, job_id: jobId, status_url: `/api/v1/jobs/${jobId}`, state: "queued", warnings: out.warnings }, meta: ctx.meta() } };
    }, { required: true });
  });

  // ---------- Audit ----------
  const auditQuery = async (ctx: Ctx, query: unknown, limit: number | null) => {
    const p = ctx.requireProject();
    const actor = qstr(query, "actor");
    const action = qstr(query, "action");
    const objectType = qstr(query, "object_type");
    const objectId = qstr(query, "object_id");
    const rows = await ctx.q<{ id: string; project_id: string | null; actor_id: string; actor_name: string | null; actor_type: string; action: string; object_type: string; object_id: string; summary: string; before_redacted: unknown; after_redacted: unknown; trace_id: string; occurred_at: Date }>(
      `SELECT id, project_id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, before_redacted, after_redacted, trace_id, occurred_at FROM audit_events
       WHERE (project_id = $1 OR project_id IS NULL) AND ($2::text IS NULL OR lower(coalesce(actor_name, actor_id)) LIKE '%' || lower($2) || '%') AND ($3::text IS NULL OR action LIKE $3 || '%') AND ($4::text IS NULL OR object_type = $4) AND ($5::text IS NULL OR object_id = $5)
       ORDER BY occurred_at DESC, id ${limit ? `LIMIT ${Math.trunc(limit)}` : ""}`,
      [p.id, actor, action, objectType, objectId]
    );
    return { rows: rows.map((r) => ({ ...r, before_redacted: redactJson(r.before_redacted), after_redacted: redactJson(r.after_redacted), occurred_at: iso(r.occurred_at) })), filters: { actor, action, objectType, objectId } };
  };

  app.get("/api/v1/audit-events", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("audit.read");
    const p = ctx.requireProject();
    const { rows, filters } = await auditQuery(ctx, req.query, 1000);
    const actions = await ctx.q<{ action: string }>("SELECT DISTINCT split_part(action, '.', 1) AS action FROM audit_events WHERE project_id = $1 OR project_id IS NULL ORDER BY 1", [p.id]);
    const pg = pageOf(rows, qstr(req.query, "cursor", 400) ?? undefined, qint(req.query, "limit", 25), `${p.id}:audit:${JSON.stringify(filters)}`);
    return sendOk(reply, { items: pg.items, action_groups: actions.map((a) => a.action) }, ctx.meta(), { page: pg.page });
  });

  app.get("/api/v1/audit-events/export.csv", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("audit.read");
    const p = ctx.requireProject();
    const { rows } = await auditQuery(ctx, req.query, 5000);
    const csv = toCsv(rows.map((r) => ({ occurred_at: r.occurred_at, actor: r.actor_name ?? r.actor_id, actor_type: r.actor_type, action: r.action, object_type: r.object_type, object_id: r.object_id, summary: r.summary, before: r.before_redacted ? JSON.stringify(r.before_redacted) : "", after: r.after_redacted ? JSON.stringify(r.after_redacted) : "", trace_id: r.trace_id })), ["occurred_at", "actor", "actor_type", "action", "object_type", "object_id", "summary", "before", "after", "trace_id"]);
    await ctx.tx((q) => ctx.audit(q, { action: "export.audit_csv", object_type: "project", object_id: p.id, summary: `Xuất CSV nhật ký audit (${rows.length} dòng)` }));
    reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="audit-${p.id}-${ctx.nowIso().slice(0, 10)}.csv"`);
    return reply.send(`﻿${csv}`);
  });
}
