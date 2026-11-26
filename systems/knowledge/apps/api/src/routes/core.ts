/**
 * Route lõi dùng chung: job, luồng sự kiện (SSE), tra cứu thành viên, danh mục tham chiếu, thông báo, badge điều hướng,
 * đọc nguồn qua cổng kiểm quyền (GET /source/:anchor_id), link tải qua gateway (kiểm quyền MỖI lần tải, AC04),
 * mô phỏng kết nối/chỉ mục (demo), webhook.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CLASSIFICATION, CONNECTOR_STATUS, DOC_TYPE, DomainError, ROLES } from "@taki/contracts";
import { fold, newId } from "@taki/domain";
import { newToken, tokenHash } from "@taki/domain/server";
import { sendOk, iso } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { membersLite } from "../lib/common";
import { aclSnapshot, decide, requireDocument, visibleDocuments } from "../lib/access";
import { INDEX_FAILURE_SIMULATION, isRevoked, readSource } from "../lib/serving";
import { registerWebhookRoutes } from "../lib/webhook";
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
  app.get("/api/v1/stream", async (req, reply) => {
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
  });

  app.get("/api/v1/members/lookup", async (req, reply) => {
    const ctx = req.ctx;
    const { ids } = z.object({ ids: z.string().max(4000) }).parse(req.query ?? {});
    const map = await membersLite(ctx, ids.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200));
    return sendOk(reply, [...map.values()], ctx.meta());
  });

  /** Bộ chọn người (người duyệt, chủ sở hữu, giao đọc). role= lọc theo vai trò; org= theo đơn vị. */
  app.get("/api/v1/members/picker", async (req, reply) => {
    const ctx = req.ctx;
    const { q, role, org } = z.object({ q: z.string().max(100).optional(), role: z.string().max(40).optional(), org: z.string().max(60).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = "m.status = 'active'";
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

  /** Danh mục tham chiếu: đơn vị, không gian (chỉ không gian có tài liệu đọc được hoặc mình quản lý), bộ sưu tập, phân loại, vai trò, kết nối. */
  app.get("/api/v1/reference", async (req, reply) => {
    const ctx = req.ctx;
    const orgs = await ctx.q("SELECT id, code, name, kind, parent_id FROM org_units ORDER BY code");
    const docs = await visibleDocuments(ctx);
    const visibleSpaces = new Set(docs.map((d) => d.space_id));
    const spaces = (await ctx.q<{ id: string; code: string; name: string; default_classification: string; owner_member_id: string | null }>("SELECT id, code, name, default_classification, owner_member_id FROM spaces ORDER BY code")).filter((s) => visibleSpaces.has(s.id) || s.owner_member_id === ctx.member.id || ctx.has("taxonomy.manage"));
    const collections = (await ctx.q<{ id: string; code: string; name: string; space_id: string }>("SELECT id, code, name, space_id FROM collections ORDER BY name")).filter((c) => visibleSpaces.has(c.space_id) || ctx.has("taxonomy.manage"));
    const policies = await ctx.q("SELECT level, label, rank, ai_allowed, download_allowed, export_requires_grant, requires_document_grant, requires_member_grant, link_ttl_seconds, offline_cache_allowed, retention_note FROM classification_policies ORDER BY rank");
    const integrations = (await ctx.q<{ kind: string; name: string; status: string; sandbox_enabled: boolean; last_success_at: Date | null }>("SELECT kind, name, status, sandbox_enabled, last_success_at FROM integrations ORDER BY kind")).map((i) => ({ ...i, last_success_at: iso(i.last_success_at), status_label: CONNECTOR_STATUS[i.status]?.label ?? i.status }));
    return sendOk(reply, { orgs, spaces, collections, classification_policies: policies, classifications: CLASSIFICATION, doc_types: DOC_TYPE, integrations, roles: Object.entries(ROLES).map(([k, r]) => ({ key: k, label: r.label, description: r.description })), today: ctx.today(), timezone: ctx.setting("business_timezone", ctx.tenant.timezone), org_ids: ctx.orgIds }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/notifications", async (req, reply) => {
    const ctx = req.ctx;
    const { unread } = z.object({ unread: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    const rows = await ctx.q(`SELECT id, category, kind, title, body, link, priority, read_at, created_at FROM notifications WHERE member_id = $1 ${unread === "1" ? "AND read_at IS NULL" : ""} ORDER BY created_at DESC LIMIT 50`, [ctx.member.id]);
    return sendOk(reply, rows.map((r: any) => ({ ...r, read_at: iso(r.read_at), created_at: iso(r.created_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/notifications/read", async (req, reply) =>
    withIdempotency(req, reply, "POST /notifications/read", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ ids: z.array(z.string().max(80)).max(200).optional(), all: z.boolean().optional() }).parse(req.body ?? {});
      if (body.all) await ctx.q("UPDATE notifications SET read_at = $2 WHERE member_id = $1 AND read_at IS NULL", [ctx.member.id, ctx.nowIso()]);
      else if (body.ids?.length) await ctx.q("UPDATE notifications SET read_at = $3 WHERE member_id = $1 AND id = ANY($2) AND read_at IS NULL", [ctx.member.id, body.ids, ctx.nowIso()]);
      ctx.emit({ to: [ctx.member.id], type: "badge.changed", data: {} });
      return { status: 200, body: { data: { ok: true }, meta: ctx.meta() } };
    })
  );

  /** Số đếm cho thanh điều hướng — chỉ tính bản ghi trong quyền của người xem. */
  app.get("/api/v1/badges", async (req, reply) => {
    const ctx = req.ctx;
    const ntf = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE member_id = $1 AND read_at IS NULL", [ctx.member.id]))[0]?.n ?? 0;
    const approvals = ctx.has("approval.decide") ? (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM approvals WHERE state = 'pending' AND $1 = ANY(reviewers)", [ctx.member.id]))[0]?.n ?? 0 : 0;
    const reading = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM reading_targets t JOIN reading_assignments a ON a.id = t.assignment_id WHERE t.member_id = $1 AND t.state = 'assigned' AND a.state = 'active'", [ctx.member.id]))[0]?.n ?? 0;
    const reviewTasks = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM review_tasks WHERE assignee_member_id = $1 AND status = 'open'", [ctx.member.id]))[0]?.n ?? 0;
    return sendOk(reply, { notifications: ntf, approvals_pending: approvals, reading_pending: reading, review_tasks: reviewTasks }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ------------------------------------------------------------ đọc nguồn qua cổng kiểm quyền (api_contract: GET /source/{anchor_id})

  app.get("/api/v1/source/:anchor_id", async (req, reply) => {
    const ctx = req.ctx;
    const { anchor_id } = req.params as { anchor_id: string };
    const s = await readSource(ctx, anchor_id);
    return sendOk(reply, { document_id: s.document.id, document_code: s.document.code, title: s.document.title, version_id: s.version.id, version_label: s.version.label, version_state: s.version.content_state, effective_from: s.version.effective_from, effective_to: s.version.effective_to, anchor_id: s.anchor.id, section: s.anchor.section_path, section_title: s.anchor.section_title, page: s.anchor.page, content: s.content, media_type: "text/markdown", stale: s.stale }, ctx.meta({ as_of: ctx.nowIso(), warnings: s.warnings }));
  });

  // ------------------------------------------------------------ link tải qua gateway (kiểm quyền MỖI lần tải, AC04)

  app.post("/api/v1/documents/:id/download-link", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/download-link", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ version_id: z.string().max(80).optional() }).parse(req.body ?? {});
      const doc = await requireDocument(ctx, id, "read");
      if (doc.serving_blocked_reason) throw new DomainError("REVOKED", "Nguồn đã bị thu hồi hoặc chặn phục vụ");
      const snap = await aclSnapshot(ctx);
      const pol = snap.policies.get(doc.classification);
      if (!pol?.download_allowed) throw new DomainError("SCOPE_DENIED", "Mức bảo mật của tài liệu không cho tải xuống; chỉ xem trực tuyến");
      const versionId = body.version_id ?? doc.current_version_id;
      if (!versionId) throw new DomainError("NOT_READY", "Tài liệu chưa có bản hiện hành để tải");
      const v = (await ctx.q<{ id: string; document_id: string }>("SELECT id, document_id FROM document_versions WHERE id = $1 AND document_id = $2", [versionId, doc.id]))[0];
      if (!v) throw new DomainError("NOT_FOUND");
      if (await isRevoked({ query: async (s, p) => ({ rows: await ctx.q(s, p) }) }, doc.id, v.id)) throw new DomainError("REVOKED");
      const { token, hash } = newToken();
      const ttl = Number((pol as any).link_ttl_seconds ?? 300);
      const expires = new Date(ctx.now().getTime() + ttl * 1000).toISOString();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO download_tokens (id, tenant_id, token_hash, member_id, document_id, version_id, purpose, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,'download',$7,$8)", [newId("dlt"), ctx.tenant.id, hash, ctx.member.id, doc.id, v.id, expires, ctx.nowIso()]);
        await ctx.audit(q, { action: "document.link_issued", object_type: "document", object_id: doc.id, summary: `Cấp link tải ${ttl} giây cho ${doc.code}` });
      });
      return { status: 200, body: { data: { url: `/api/v1/files/${token}`, expires_at: expires, ttl_seconds: ttl, note: "Link đi qua gateway: quyền và trạng thái thu hồi được kiểm lại ở mỗi lần tải" }, meta: ctx.meta() } };
    })
  );

  app.get("/api/v1/files/:token", async (req, reply) => {
    const ctx = req.ctx;
    const { token } = req.params as { token: string };
    const t = (await ctx.q<{ id: string; member_id: string; document_id: string; version_id: string; expires_at: Date }>("SELECT id, member_id, document_id, version_id, expires_at FROM download_tokens WHERE token_hash = $1", [tokenHash(token)]))[0];
    if (!t || t.member_id !== ctx.member.id) throw new DomainError("NOT_FOUND");
    if (new Date(t.expires_at).getTime() <= ctx.now().getTime()) throw new DomainError("SCOPE_DENIED", "Link tải đã hết hạn");
    // Kiểm quyền và thu hồi MỚI ở mỗi lần tải (không chỉ dựa thời hạn URL)
    const doc = await requireDocument(ctx, t.document_id, "read").catch(async (e) => {
      await ctx.tx((q) => ctx.audit(q, { action: "document.download_denied", object_type: "document", object_id: t.document_id, summary: "Tải bị chặn: không còn quyền", outcome: "denied" }));
      throw e;
    });
    if (await isRevoked({ query: async (s, p) => ({ rows: await ctx.q(s, p) }) }, doc.id, t.version_id) || doc.serving_blocked_reason) {
      await ctx.tx((q) => ctx.audit(q, { action: "document.download_denied", object_type: "document", object_id: doc.id, summary: "Tải bị chặn: nguồn đã thu hồi", outcome: "denied" }));
      throw new DomainError("REVOKED");
    }
    const v = (await ctx.q<{ content: string; label: string }>("SELECT content, label FROM document_versions WHERE id = $1", [t.version_id]))[0];
    await ctx.tx(async (q) => {
      await q.query("UPDATE download_tokens SET use_count = use_count + 1, last_used_at = $2 WHERE id = $1", [t.id, ctx.nowIso()]);
      await ctx.audit(q, { action: "document.downloaded", object_type: "document", object_id: doc.id, summary: `Tải ${doc.code} ${v.label}` });
    });
    return reply.header("content-type", "text/markdown; charset=utf-8").header("content-disposition", `attachment; filename="${encodeURIComponent(`${doc.code}-${v.label}.md`)}"`).send(v.content);
  });

  // ------------------------------------------------------------ mô phỏng (chỉ demo; quản trị kỹ thuật)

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

  /** Mô phỏng dịch vụ chỉ mục lỗi cho một phiên bản (AC16). Chỉ demo, admin kỹ thuật. */
  app.post("/api/v1/admin/simulate/index-failure", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/simulate/index-failure", async () => {
      const ctx = req.ctx;
      ctx.require("admin.ops");
      if (ctx.config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chỉ có ở chế độ demo");
      const body = z.strictObject({ version_id: z.string().max(80), fail: z.boolean() }).parse(req.body ?? {});
      if (body.fail) INDEX_FAILURE_SIMULATION.add(body.version_id);
      else INDEX_FAILURE_SIMULATION.delete(body.version_id);
      await ctx.tx((q) => ctx.audit(q, { action: "index.simulate_failure", object_type: "document_version", object_id: body.version_id, summary: body.fail ? "Bật mô phỏng lỗi chỉ mục" : "Tắt mô phỏng lỗi chỉ mục" }));
      return { status: 200, body: { data: { version_id: body.version_id, fail: body.fail }, meta: ctx.meta() } };
    })
  );

  /** Quyết định ACL nhanh cho UI (ẩn/khoá nút). Server vẫn kiểm lại ở từng lệnh. */
  app.get("/api/v1/documents/:id/my-access", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const doc = await requireDocument(ctx, id, "read");
    const snap = await aclSnapshot(ctx);
    const acts = ["read", "edit", "submit", "review", "publish", "revoke", "export", "manage"] as const;
    return sendOk(reply, Object.fromEntries(acts.map((a) => [a, decide(snap, ctx.principal, doc, a).allowed])), ctx.meta());
  });
}
