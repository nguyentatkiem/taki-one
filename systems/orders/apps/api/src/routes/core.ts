/**
 * Route lõi dùng chung: job, luồng sự kiện (SSE), tra cứu thành viên, danh mục tham chiếu, thông báo, badge điều hướng,
 * tài liệu (link ký ngắn hạn + kiểm tra quyền lại mỗi lần tải), mô phỏng kết nối (demo), webhook.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CONNECTOR_STATUS, DomainError, ROLES } from "@taki/contracts";
import { fold } from "@taki/domain";
import { signUrl, verifySignedUrl } from "@taki/domain/server";
import { sendOk, iso, money } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { membersLite } from "../lib/common";
import { checkDocumentAccess, renderDocument } from "../lib/documents";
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
    if (j.created_by && j.created_by !== ctx.member.id && !ctx.has("audit.read")) throw new DomainError("NOT_FOUND");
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

  /** Bộ chọn người (giao việc, uỷ quyền, chủ trì ngoại lệ). role= lọc theo vai trò. */
  app.get("/api/v1/members/picker", async (req, reply) => {
    const ctx = req.ctx;
    const { q, role } = z.object({ q: z.string().max(100).optional(), role: z.string().max(40).optional() }).parse(req.query ?? {});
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
    const rows = await ctx.q<{ id: string }>(`SELECT m.id FROM members m WHERE ${where} ORDER BY m.display_name LIMIT 30`, params);
    const map = await membersLite(ctx, rows.map((r) => r.id));
    return sendOk(reply, rows.map((r) => map.get(r.id)).filter(Boolean), ctx.meta());
  });

  /** Danh mục tham chiếu: pháp nhân trong phạm vi, đội, sản phẩm, mẫu hợp đồng, tài khoản nhận (bản che), kết nối, vai trò. */
  app.get("/api/v1/reference", async (req, reply) => {
    const ctx = req.ctx;
    const legal_entities = await ctx.q("SELECT id, code, name, short_name, currency, timezone FROM legal_entities WHERE id = ANY($1) ORDER BY code", [ctx.legalEntityIds]);
    const teams = await ctx.q("SELECT id, name, kind, lead_member_id FROM teams ORDER BY name");
    const products = ctx.scope === "none" ? [] : await ctx.q("SELECT id, sku, name, version, kind, unit, default_tax_state, default_tax_rate FROM products ORDER BY sku");
    const templates = ctx.has("contract.read") ? await ctx.q("SELECT t.id, t.code, t.name, t.deal_type, t.current_version_id, v.version AS current_version FROM contract_templates t LEFT JOIN template_versions v ON v.id = t.current_version_id ORDER BY t.name") : [];
    const accounts = ctx.scope === "legal_entity" ? await ctx.q("SELECT a.id, a.code, a.legal_entity_id, a.purpose, a.currency, v.id AS version_id, v.version, v.bank_name, v.account_name, v.account_no_masked, v.is_simulated FROM receiving_accounts a JOIN receiving_account_versions v ON v.id = a.current_version_id WHERE a.legal_entity_id = ANY($1) ORDER BY a.code", [ctx.legalEntityIds]) : [];
    const integrations = (await ctx.q<{ kind: string; name: string; status: string; sandbox_enabled: boolean; last_sync_at: Date | null }>("SELECT kind, name, status, sandbox_enabled, last_sync_at FROM integrations ORDER BY kind")).map((i) => ({ ...i, last_sync_at: iso(i.last_sync_at), status_label: CONNECTOR_STATUS[i.status]?.label ?? i.status }));
    return sendOk(reply, { legal_entities, teams, products: products.map((p: any) => ({ ...p, default_tax_rate: p.default_tax_rate === null ? null : money(p.default_tax_rate) })), templates, accounts, integrations, roles: Object.entries(ROLES).map(([k, r]) => ({ key: k, label: r.label, scope: r.scope })), today: ctx.today(), timezone: ctx.setting("business_timezone", ctx.tenant.timezone), scope: ctx.scope, legal_entity_ids: ctx.legalEntityIds }, ctx.meta({ as_of: ctx.nowIso() }));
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

  /** Số đếm cho thanh điều hướng (chỉ tính bản ghi trong quyền). */
  app.get("/api/v1/badges", async (req, reply) => {
    const ctx = req.ctx;
    const ntf = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE member_id = $1 AND read_at IS NULL", [ctx.member.id]))[0]?.n ?? 0;
    // Đếm cả yêu cầu tôi duyệt theo uỷ quyền còn hiệu lực (cùng điều kiện với GET /approvals)
    const approvals = (await ctx.q<{ n: number }>(
      "SELECT count(*)::int AS n FROM approval_requests a WHERE a.state = 'pending' AND a.requested_by <> $2 AND (($4 AND a.approver_roles && $1::text[] AND a.legal_entity_id = ANY($3)) OR EXISTS (SELECT 1 FROM delegations d JOIN memberships dm ON dm.member_id = d.from_member_id AND dm.status = 'active' WHERE d.to_member_id = $2 AND d.status = 'active' AND d.starts_at <= $5 AND d.ends_at > $5 AND a.object_type = ANY(d.object_types) AND (d.legal_entity_id IS NULL OR d.legal_entity_id = a.legal_entity_id) AND (d.max_amount IS NULL OR a.amount IS NULL OR abs(a.amount) <= d.max_amount) AND dm.roles && a.approver_roles AND d.from_member_id <> a.requested_by))",
      [ctx.roles, ctx.member.id, ctx.legalEntityIds, ctx.has("approval.decide"), ctx.nowIso()]
    ))[0]?.n ?? 0;
    const exceptions = ctx.has("exception.manage") ? (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM recon_exceptions WHERE status IN ('open','assigned','investigating') AND legal_entity_id = ANY($1)", [ctx.legalEntityIds]))[0]?.n ?? 0 : 0;
    const pendingReceipts = ctx.has("receipt.confirm") ? (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM receipts WHERE status = 'pending_verification' AND legal_entity_id = ANY($1)", [ctx.legalEntityIds]))[0]?.n ?? 0 : 0;
    return sendOk(reply, { notifications: ntf, approvals_pending: approvals, exceptions_open: exceptions, receipts_pending: pendingReceipts }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ------------------------------------------------------------ Tài liệu: link ký ngắn hạn, quyền kiểm tra lại mỗi lần tải

  app.post("/api/v1/documents/:id/link", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/link", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const doc = await checkDocumentAccess(ctx, id);
      const exp = Math.floor(ctx.now().getTime() / 1000) + 300;
      const sig = signUrl(ctx.config.signedUrlSecret, doc.id, ctx.member.id, exp);
      await ctx.tx((q) => ctx.audit(q, { action: "document.link_issued", object_type: "document", object_id: doc.id, summary: `Cấp link tải 5 phút cho ${doc.file_name}` }));
      return { status: 200, body: { data: { url: `/api/v1/documents/${doc.id}/download?exp=${exp}&sig=${sig}`, expires_at: new Date(exp * 1000).toISOString(), sha256: doc.sha256, is_simulated: doc.is_simulated }, meta: ctx.meta() } };
    })
  );

  app.get("/api/v1/documents/:id/download", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { exp, sig } = z.object({ exp: z.coerce.number().int(), sig: z.string().max(200) }).parse(req.query ?? {});
    if (!verifySignedUrl(ctx.config.signedUrlSecret, id, ctx.member.id, exp, sig, Math.floor(ctx.now().getTime() / 1000))) throw new DomainError("SCOPE_DENIED", "Link tải đã hết hạn hoặc không thuộc phiên của bạn");
    const doc = await checkDocumentAccess(ctx, id);
    const out = await renderDocument(ctx, doc);
    await ctx.tx((q) => ctx.audit(q, { action: "document.downloaded", object_type: "document", object_id: doc.id, summary: `Tải ${doc.file_name}` }));
    return reply.header("content-type", out.mime).header("content-disposition", `inline; filename="${encodeURIComponent(doc.file_name.replace(/\.pdf$/, ".txt"))}"`).send(out.body);
  });

  // ------------------------------------------------------------ Mô phỏng kết nối (chỉ demo; quản trị kỹ thuật)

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
}
