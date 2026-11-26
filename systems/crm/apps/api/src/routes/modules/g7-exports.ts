/**
 * Xuất dữ liệu (hợp đồng "G7 → xuất dữ liệu", AC29, AC20): quyền riêng data.export + xác thực lại; job chạy dùng …VisibilitySql
 * TẠI LÚC CHẠY (theo người yêu cầu, dựng lại quyền); CSV qua toCsv (chống chèn công thức); link tải ngắn hạn (token chỉ lưu hash),
 * khi tải KIỂM TRA LẠI quyền + hạn và loại bản ghi đã mất quyền; audit người xuất, phạm vi, số dòng.
 */
import type { FastifyInstance } from "fastify";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { fold, newId, toCsv } from "@taki/domain";
import { registerJobHandler, type RuntimeDeps } from "@taki/runtime";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { acceptJob, membersLite } from "../../lib/common";
import { notify } from "../../lib/notify";
import { realtime } from "../../realtime";
import { customerVisibilitySql, leadVisibilitySql, maskContactFields, opportunityVisibilitySql } from "../../lib/access";
import { g7Config, memberCtx } from "./g7-shared";

const KIND_LABEL: Record<string, string> = { leads: "Lead", customers: "Khách hàng", opportunities: "Cơ hội" };
const zFilters = z.strictObject({
  status: z.string().max(30).optional(),
  q: z.string().max(100).optional(),
  owner_id: z.string().max(80).optional(),
  team_id: z.string().max(80).optional(),
  pipeline_id: z.string().max(80).optional(),
  stage_id: z.string().max(80).optional()
}).default({});
const zExport = z.strictObject({ kind: z.enum(["leads", "customers", "opportunities"]), filters: zFilters });

const COLUMNS: Record<string, { cols: string[]; headers: string[] }> = {
  leads: { cols: ["code", "full_name", "org_name", "phone", "email", "source", "status", "owner", "need", "product", "received_at", "score"], headers: ["Mã", "Họ tên", "Tổ chức", "Điện thoại", "Email", "Nguồn", "Trạng thái", "Người phụ trách", "Nhu cầu", "Sản phẩm quan tâm", "Thời điểm nhận", "Điểm ưu tiên"] },
  customers: { cols: ["code", "display_name", "kind", "lifecycle", "owner", "region", "segment", "created_at"], headers: ["Mã", "Tên khách hàng", "Loại", "Giai đoạn", "Người phụ trách", "Khu vực", "Phân khúc", "Ngày tạo"] },
  opportunities: { cols: ["code", "name", "customer", "stage", "status", "amount", "currency", "expected_close_date", "owner", "next_action", "next_action_due_at"], headers: ["Mã", "Tên cơ hội", "Khách hàng", "Giai đoạn", "Trạng thái", "Giá trị kỳ vọng", "Tiền tệ", "Ngày dự kiến chốt", "Người phụ trách", "Bước tiếp", "Hạn bước tiếp"] }
};

function tokenFor(id: string, expiresAt: string): string {
  return createHmac("sha256", g7Config().signedUrlSecret).update(`export:${id}:${expiresAt}`).digest("base64url");
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Bản ghi xuất được của người yêu cầu TẠI LÚC GỌI (lọc quyền trước, rồi mới lọc theo bộ lọc). onlyIds: giới hạn trong tập đã chụp ở job. */
async function exportRows(ctx: Ctx, kind: string, filters: Record<string, string | undefined>, onlyIds?: string[]): Promise<{ rows: Record<string, unknown>[]; ids: string[]; excluded: number }> {
  const p: unknown[] = [];
  const add = (v: unknown) => { p.push(v); return `$${p.length}`; };
  const where: string[] = [];
  let sql: string;
  if (kind === "leads") {
    where.push(leadVisibilitySql(ctx, "l", p));
    if (filters.status) where.push(`l.status = ${add(filters.status)}`);
    if (filters.owner_id) where.push(`l.owner_id = ${add(filters.owner_id)}`);
    if (filters.team_id) where.push(`l.team_id = ${add(filters.team_id)}`);
    if (filters.q) where.push(`l.search_text LIKE ${add(`%${fold(filters.q)}%`)}`);
    if (onlyIds) where.push(`l.id = ANY(${add(onlyIds)})`);
    sql = `SELECT l.id, l.code, l.full_name, l.org_name, l.phone, l.email, l.source, l.status, l.owner_id, l.need, p.name AS product, l.received_at, l.score, l.is_test, (l.status = 'merged') AS merged FROM leads l LEFT JOIN products p ON p.id = l.product_interest WHERE ${where.join(" AND ")} ORDER BY l.code`;
  } else if (kind === "customers") {
    if (!ctx.has("customer.read")) return { rows: [], ids: [], excluded: 0 };
    where.push(customerVisibilitySql(ctx, "c", p));
    if (filters.status) where.push(`c.lifecycle = ${add(filters.status)}`);
    if (filters.owner_id) where.push(`c.owner_id = ${add(filters.owner_id)}`);
    if (filters.team_id) where.push(`c.team_id = ${add(filters.team_id)}`);
    if (filters.q) where.push(`c.search_text LIKE ${add(`%${fold(filters.q)}%`)}`);
    if (onlyIds) where.push(`c.id = ANY(${add(onlyIds)})`);
    sql = `SELECT c.id, c.code, c.display_name, c.kind, c.lifecycle, c.owner_id, c.region, c.segment, c.created_at, c.is_test, (c.merged_into_id IS NOT NULL) AS merged FROM customers c WHERE ${where.join(" AND ")} ORDER BY c.code`;
  } else {
    where.push(opportunityVisibilitySql(ctx, "o", p));
    if (filters.status) where.push(`o.status = ${add(filters.status)}`);
    if (filters.owner_id) where.push(`o.owner_id = ${add(filters.owner_id)}`);
    if (filters.team_id) where.push(`o.team_id = ${add(filters.team_id)}`);
    if (filters.pipeline_id) where.push(`o.pipeline_id = ${add(filters.pipeline_id)}`);
    if (filters.stage_id) where.push(`o.stage_id = ${add(filters.stage_id)}`);
    if (filters.q) where.push(`o.search_text LIKE ${add(`%${fold(filters.q)}%`)}`);
    if (onlyIds) where.push(`o.id = ANY(${add(onlyIds)})`);
    sql = `SELECT o.id, o.code, o.name, c.display_name AS customer, s.name AS stage, o.status, o.amount::text AS amount, o.currency, o.expected_close_date::text AS expected_close_date, o.owner_id, o.next_action, o.next_action_due_at, o.is_test, false AS merged FROM opportunities o JOIN customers c ON c.id = o.customer_id JOIN pipeline_stages s ON s.id = o.stage_id WHERE ${where.join(" AND ")} ORDER BY o.code`;
  }
  const raw = await ctx.q(sql, p);
  const kept = raw.filter((r) => !r.is_test && !r.merged);
  const names = await membersLite(ctx, kept.map((r) => r.owner_id));
  const rows = kept.map((r) => {
    const base: Record<string, unknown> = { ...r, owner: r.owner_id ? names.get(r.owner_id)?.full_name ?? "" : "", received_at: iso(r.received_at), created_at: iso(r.created_at), next_action_due_at: iso(r.next_action_due_at), amount: money(r.amount) };
    return kind === "leads" ? maskContactFields(ctx, base) : base;
  });
  return { rows, ids: kept.map((r) => r.id), excluded: raw.length - kept.length };
}

async function runExport(deps: RuntimeDeps, tenant: string, exportId: string) {
  const job = (await deps.db.tq(tenant, "SELECT * FROM export_jobs WHERE id = $1", [exportId]))[0];
  if (!job || !["queued", "running"].includes(job.status)) return;
  const now = deps.clock.nowIso();
  const fail = (msg: string) => deps.db.tenantTx(tenant, (q) => q.query("UPDATE export_jobs SET status = 'failed', error = $2, finished_at = $3 WHERE id = $1", [exportId, msg, now]));
  let ctx: Ctx;
  try {
    ctx = await memberCtx(deps, tenant, job.created_by, `export_${exportId}`);
  } catch {
    await fail("Người yêu cầu không còn quyền trong doanh nghiệp tại lúc chạy");
    return;
  }
  if (!ctx.has("data.export")) {
    await fail("Người yêu cầu không còn quyền xuất dữ liệu tại lúc chạy");
    return;
  }
  const { rows, ids, excluded } = await exportRows(ctx, job.kind, job.filters ?? {});
  const spec = COLUMNS[job.kind];
  const csv = toCsv(rows, spec.cols, spec.headers);
  const minutes = Number(ctx.setting("export_link_minutes", 10));
  const expiresAt = new Date(Date.parse(now) + minutes * 60_000).toISOString();
  const token = tokenFor(exportId, expiresAt);
  await deps.db.tenantTx(tenant, async (q) => {
    await q.query("UPDATE export_jobs SET status = 'ready', row_count = $2, excluded_count = $3, scope_snapshot = $4, content = $5, token_hash = $6, expires_at = $7, finished_at = $8, error = NULL WHERE id = $1", [exportId, rows.length, excluded, JSON.stringify({ scope: ctx.scope, member_id: ctx.member.id, ids, filters: job.filters ?? {}, at: now, masked_contacts: job.kind === "leads" && rows.some((r) => (r as any).contact_masked) }), csv, sha(token), expiresAt, now]);
    await ctx.audit(q, { action: "export.completed", object_type: "export_job", object_id: exportId, summary: `Xuất ${KIND_LABEL[job.kind]}: ${rows.length} dòng trong phạm vi quyền tại lúc chạy (${ctx.scope})`, after: { rows: rows.length, excluded_test_or_merged: excluded, scope: ctx.scope, filters: job.filters ?? {} } });
    await notify(q, { tenant_id: tenant, member_ids: [job.created_by], kind: "export_ready", title: `Tệp xuất ${KIND_LABEL[job.kind]} đã sẵn sàng`, body: `${rows.length} dòng; link tải hết hạn sau ${minutes} phút`, link: "/admin/roles?tab=exports", object_type: "export_job", object_id: exportId, dedupe_key: `export:${exportId}`, at: now, skip_actor: false });
  });
}

registerJobHandler("report", "g7_export", async (deps, job) => {
  const id = String(job.payload.export_id);
  await runExport(deps, job.tenant_id, id);
  const r = (await deps.db.tq<{ created_by: string; status: string }>(job.tenant_id, "SELECT created_by, status FROM export_jobs WHERE id = $1", [id]))[0];
  if (r) realtime.publish(job.tenant_id, [r.created_by], { type: "export.updated", data: { id, status: r.status }, at: deps.clock.nowIso() });
  return { state: "done" };
});

function view(r: Record<string, any>, now: string) {
  const expired = r.status === "ready" && r.expires_at && iso(r.expires_at)! <= now;
  const status = expired ? "expired" : r.status;
  return {
    id: r.id, kind: r.kind, kind_label: KIND_LABEL[r.kind] ?? r.kind, filters: r.filters ?? {}, status, row_count: r.row_count, excluded_count: r.excluded_count, scope: r.scope_snapshot?.scope ?? null,
    expires_at: iso(r.expires_at), download_count: r.download_count, created_at: iso(r.created_at), finished_at: iso(r.finished_at), error: r.error,
    download_url: status === "ready" && r.expires_at ? `/api/v1/exports/${r.id}/download?token=${tokenFor(r.id, iso(r.expires_at)!)}` : null
  };
}

export async function registerExports(app: FastifyInstance, _deps: ServerDeps) {
  app.post("/api/v1/exports", async (req, reply) =>
    withIdempotency(req, reply, "POST /exports", async () => {
      const ctx = req.ctx;
      ctx.require("data.export");
      ctx.requireStepUp();
      const body = zExport.parse(req.body ?? {});
      const id = newId("exp");
      const now = ctx.nowIso();
      return ctx.tx(async (q) => {
        await q.query("INSERT INTO export_jobs (id, tenant_id, kind, filters, status, created_by, created_at) VALUES ($1,$2,$3,$4,'queued',$5,$6)", [id, ctx.tenant.id, body.kind, JSON.stringify(body.filters ?? {}), ctx.member.id, now]);
        await ctx.audit(q, { action: "export.requested", object_type: "export_job", object_id: id, summary: `Yêu cầu xuất ${KIND_LABEL[body.kind]} (phạm vi ${ctx.scope})`, after: { kind: body.kind, filters: body.filters ?? {}, scope: ctx.scope } });
        return acceptJob(ctx, q, { queue: "report", kind: "g7_export", payload: { export_id: id }, dedupe_key: `g7export:${id}` }, { export_id: id });
      });
    }, { required: true })
  );

  app.get("/api/v1/exports", async (req, reply) => {
    const ctx = req.ctx;
    const rows = await ctx.q("SELECT * FROM export_jobs WHERE created_by = $1 ORDER BY created_at DESC LIMIT 50", [ctx.member.id]);
    return sendOk(reply, rows.map((r) => view(r, ctx.nowIso())), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  app.get("/api/v1/exports/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const r = (await ctx.q("SELECT * FROM export_jobs WHERE id = $1 AND created_by = $2", [id, ctx.member.id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    return sendOk(reply, view(r, ctx.nowIso()), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Cấp lại link tải ngắn hạn (kiểm tra lại quyền xuất). */
  app.post("/api/v1/exports/:id/link", async (req, reply) =>
    withIdempotency(req, reply, "POST /exports/:id/link", async () => {
      const ctx = req.ctx;
      ctx.require("data.export");
      ctx.requireStepUp();
      const { id } = req.params as { id: string };
      const r = (await ctx.q("SELECT * FROM export_jobs WHERE id = $1 AND created_by = $2", [id, ctx.member.id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      if (!["ready", "expired"].includes(r.status) || !r.scope_snapshot?.ids) throw new DomainError("CONFLICT", "Tệp xuất chưa sẵn sàng hoặc không còn dữ liệu để cấp lại link");
      const expiresAt = new Date(ctx.now().getTime() + Number(ctx.setting("export_link_minutes", 10)) * 60_000).toISOString();
      const token = tokenFor(id, expiresAt);
      await ctx.tx(async (q) => {
        await q.query("UPDATE export_jobs SET status = 'ready', token_hash = $2, expires_at = $3 WHERE id = $1", [id, sha(token), expiresAt]);
        await ctx.audit(q, { action: "export.link_issued", object_type: "export_job", object_id: id, summary: "Cấp lại link tải ngắn hạn" });
      });
      return { status: 200, body: { data: { id, expires_at: expiresAt, download_url: `/api/v1/exports/${id}/download?token=${token}` }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tải: kiểm tra token + hạn + quyền xuất + quyền bản ghi HIỆN TẠI; bản ghi đã mất quyền bị loại khỏi tệp. */
  app.get("/api/v1/exports/:id/download", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { token } = z.object({ token: z.string().min(10).max(200) }).parse(req.query ?? {});
    const r = (await ctx.q("SELECT * FROM export_jobs WHERE id = $1 AND created_by = $2", [id, ctx.member.id]))[0];
    if (!r || !r.token_hash) throw new DomainError("NOT_FOUND");
    const a = Buffer.from(sha(token));
    const b = Buffer.from(String(r.token_hash));
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new DomainError("NOT_FOUND", "Link tải không hợp lệ");
    if (!r.expires_at || iso(r.expires_at)! <= ctx.nowIso()) throw new DomainError("CONFLICT", "Link tải đã hết hạn; tạo link mới");
    if (r.status !== "ready") throw new DomainError("CONFLICT", "Tệp xuất chưa sẵn sàng");
    if (!ctx.has("data.export")) {
      await ctx.tx((q) => ctx.audit(q, { action: "export.download_denied", object_type: "export_job", object_id: id, summary: "Từ chối tải: không còn quyền xuất dữ liệu", outcome: "denied" }));
      throw new DomainError("SCOPE_DENIED", "Bạn không còn quyền xuất dữ liệu");
    }
    const snap: string[] = r.scope_snapshot?.ids ?? [];
    const { rows } = await exportRows(ctx, r.kind, r.filters ?? {}, snap);
    const spec = COLUMNS[r.kind];
    const csv = rows.length === Number(r.row_count) && r.content ? String(r.content) : toCsv(rows, spec.cols, spec.headers);
    const dropped = snap.length - rows.length;
    await ctx.tx(async (q) => {
      await q.query("UPDATE export_jobs SET download_count = download_count + 1 WHERE id = $1", [id]);
      await ctx.audit(q, { action: "export.downloaded", object_type: "export_job", object_id: id, summary: `Tải tệp xuất ${KIND_LABEL[r.kind]}: ${rows.length} dòng${dropped > 0 ? `, loại ${dropped} dòng đã mất quyền` : ""}`, after: { rows: rows.length, dropped_no_longer_permitted: Math.max(0, dropped) } });
    });
    reply.header("content-type", "text/csv; charset=utf-8");
    reply.header("content-disposition", `attachment; filename="taki-crm-${r.kind}-${id.slice(-6)}.csv"`);
    reply.header("x-export-rows", String(rows.length));
    reply.header("x-export-dropped", String(Math.max(0, dropped)));
    return reply.send(`﻿${csv}`);
  });
}
