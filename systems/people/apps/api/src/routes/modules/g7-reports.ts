/**
 * Xuất báo cáo (S01, S38, S40): POST /report-jobs trả 202 + job. Handler dựng lại quyền và phạm vi của người yêu cầu
 * tại thời điểm chạy (T005), không xuất lương khi chỉ có quyền tổng hợp, gộp nhóm nhỏ (T116), CSV chống formula injection (T112),
 * watermark + hết hạn. Tải qua URL ký ngắn hạn, dùng một lần, kiểm tra lại quyền khi tải; hết hạn → chặn, cấp lại sau kiểm tra quyền (T007).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zId, zPeriod } from "@taki/contracts";
import { newId, toCsv, redactPii } from "@taki/domain";
import { hashPayload, hmac, safeEqual, sha256 } from "@taki/domain/hash";
import { registerJobHandler, stillOwns, type ClaimedJob, type JobOutcome, type RuntimeDeps } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { acceptJob, employeeDirectory } from "../../lib/scope";
import type { ServerDeps } from "../../server";
import { computeAnalytics, computeOverview } from "./g7-analytics";
import { assertUnitInScope, ctxForJob, defaultPeriod, periodEnd, unitTree } from "./g7-shared";

export const REPORT_KINDS = ["overview_summary", "people_analytics", "headcount_list", "audit_events"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
const KIND_LABEL: Record<ReportKind, string> = { overview_summary: "Tổng quan nhân sự", people_analytics: "Phân tích nguồn lực", headcount_list: "Danh sách nhân sự", audit_events: "Nhật ký kiểm toán" };
const DOWNLOAD_TTL_MIN = 5;
const EXPORT_TTL_HOURS = 24;

const zReportJob = z.strictObject({
  kind: z.enum(REPORT_KINDS),
  period: zPeriod.optional(),
  unit_id: zId.optional(),
  include_salary: z.boolean().default(false)
});

/** Quyền theo loại báo cáo; dùng cả lúc tạo job, lúc job chạy và lúc tải. */
export function assertReportPermission(ctx: Ctx, kind: ReportKind, includeSalary: boolean) {
  if (kind === "audit_events") ctx.require("audit.read");
  else ctx.require("report.export");
  if (kind === "overview_summary") ctx.require("overview.read");
  if (kind === "people_analytics") ctx.require("analytics.read");
  if (kind === "headcount_list") ctx.require("employee.read");
  if (includeSalary) {
    if (kind !== "headcount_list") throw new DomainError("VALIDATION_FAILED", "Chỉ danh sách nhân sự có tuỳ chọn kèm lương", { fieldErrors: { include_salary: "Không áp dụng cho loại báo cáo này" } });
    if (!ctx.canSeeField("comp")) throw new DomainError("SCOPE_DENIED", "Bạn chỉ có quyền số liệu tổng hợp; không xuất lương cá nhân", { context: { field: "comp" } });
  }
}

function watermark(ctx: Ctx, exportId: string): string {
  return `TAKI PEOPLE OS · ${ctx.tenant.is_demo ? "Dữ liệu minh hoạ · " : ""}Xuất bởi ${ctx.user.name} (${ctx.user.id}) · ${ctx.nowIso()} · Mã tệp ${exportId} · Không chia sẻ ngoài phạm vi được cấp`;
}

interface Built { columns: string[]; headers: string[]; rows: Record<string, unknown>[]; suppressed: number; classification: "internal" | "confidential" | "restricted"; notes: string[] }

/** Dựng nội dung theo quyền của ctx (ctx của job = quyền hiện tại của người yêu cầu). */
export async function buildReport(ctx: Ctx, kind: ReportKind, filters: { period: string; unit_id: string | null; include_salary: boolean }): Promise<Built> {
  if (kind === "overview_summary") {
    const o = (await computeOverview(ctx, { period: filters.period, unit_id: filters.unit_id, employment_type: null })).data;
    const rows: Record<string, unknown>[] = [
      { metric: "Nhân sự đang làm (người)", value: o.headcount.value, definition: o.headcount.definition, as_of: o.headcount.as_of },
      { metric: "FTE", value: o.fte.value, definition: o.fte.definition, as_of: o.headcount.as_of },
      { metric: "Ngoại lệ công chưa xử lý", value: o.exceptions.open, definition: "Ngoại lệ mở hoặc đã giải trình chờ duyệt trong kỳ", as_of: o.as_of },
      { metric: "Thẻ KPI đủ dữ liệu (tỷ lệ)", value: o.kpi_coverage.value ?? "N/A", definition: o.kpi_coverage.reason_null ?? o.kpi_coverage.definition, as_of: o.as_of },
      { metric: "Hồ sơ chờ phê duyệt", value: o.approvals.total, definition: "Trong phạm vi người xuất", as_of: o.as_of }
    ];
    if (o.gross_forecast) rows.push({ metric: "Quỹ gross dự kiến (tổng hợp)", value: o.gross_forecast.value ?? "N/A", definition: o.gross_forecast.source, as_of: o.as_of });
    for (const u of o.unit_mix.rows) rows.push({ metric: `Nhân sự: ${u.name}`, value: u.headcount, definition: u.suppressed ? "Nhóm đã gộp theo ngưỡng riêng tư" : "Headcount cuối kỳ", as_of: o.headcount.as_of });
    return { columns: ["metric", "value", "definition", "as_of"], headers: ["Chỉ số", "Giá trị", "Định nghĩa / nguồn", "Tính đến"], rows, suppressed: o.unit_mix.suppressed_groups, classification: o.gross_forecast ? "confidential" : "internal", notes: [] };
  }
  if (kind === "people_analytics") {
    const a = (await computeAnalytics(ctx, { period: filters.period, unit_id: filters.unit_id, employment_type: null })).data;
    const canCost = ctx.has("analytics.cost");
    const rows: Record<string, unknown>[] = [];
    for (const r of a.by_unit.rows) rows.push({ group: "Đơn vị", label: r.label, headcount: r.headcount, fte: r.fte, employer_cost: canCost ? r.employer_cost ?? "N/A" : "Đã ẩn theo quyền", cost_per_fte: canCost ? r.cost_per_fte ?? "N/A" : "Đã ẩn theo quyền" });
    for (const r of a.by_contract) rows.push({ group: "Loại hợp đồng", label: r.label, headcount: r.count, fte: "", employer_cost: "", cost_per_fte: "" });
    for (const r of a.by_tenure) rows.push({ group: "Thâm niên", label: r.label, headcount: r.count, fte: "", employer_cost: "", cost_per_fte: "" });
    rows.push({ group: "Biến động", label: `Nghỉ việc ${a.turnover.exits} / bình quân ${a.turnover.average_headcount}`, headcount: a.turnover.value ?? "N/A", fte: "", employer_cost: "", cost_per_fte: "" });
    return { columns: ["group", "label", "headcount", "fte", "employer_cost", "cost_per_fte"], headers: ["Nhóm", "Hạng mục", "Headcount / giá trị", "FTE", "Chi phí doanh nghiệp", "Chi phí/FTE"], rows, suppressed: a.suppressed_groups, classification: canCost ? "confidential" : "internal", notes: a.notes };
  }
  if (kind === "headcount_list") {
    const tree = await unitTree(ctx, periodEnd(filters.period));
    assertUnitInScope(ctx, tree, filters.unit_id);
    let dir = await employeeDirectory(ctx);
    if (filters.unit_id) {
      const set = new Set<string>([filters.unit_id]);
      let grew = true;
      while (grew) { grew = false; for (const u of tree.values()) if (u.parent_id && set.has(u.parent_id) && !set.has(u.id)) { set.add(u.id); grew = true; } }
      dir = dir.filter((d) => d.unit_id && set.has(d.unit_id));
    }
    const salary = new Map<string, string>();
    if (filters.include_salary && ctx.canSeeField("comp")) {
      const ids = dir.map((d) => d.employment_id);
      const comp = await ctx.q<{ employment_id: string; base_amount: string }>("SELECT DISTINCT ON (employment_id) employment_id, base_amount::text FROM compensation_revisions WHERE employment_id = ANY($1) AND status IN ('active','approved') AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2) ORDER BY employment_id, valid_from DESC", [ids, ctx.today()]);
      for (const c of comp) salary.set(c.employment_id, c.base_amount.replace(/\.0+$/, ""));
    }
    const cols = ["employee_code", "full_name", "unit_name", "position_title", "employment_type", "status", "hire_date"];
    const heads = ["Mã NV", "Họ tên", "Đơn vị", "Vị trí", "Loại", "Trạng thái", "Ngày vào"];
    if (filters.include_salary) { cols.push("base_salary"); heads.push("Lương cơ bản (VND)"); }
    const TYPE: Record<string, string> = { full_time: "Toàn thời gian", part_time: "Bán thời gian", intern: "Thực tập", contractor: "Khoán việc", collaborator: "Cộng tác viên" };
    const STATUS: Record<string, string> = { prehire: "Sắp vào làm", active: "Đang làm", exiting: "Đang nghỉ việc", ended: "Đã nghỉ" };
    return { columns: cols, headers: heads, rows: dir.map((d) => ({ ...d, employment_type: TYPE[d.employment_type] ?? d.employment_type, status: STATUS[d.status] ?? d.status, base_salary: salary.get(d.employment_id) ?? "" })), suppressed: 0, classification: filters.include_salary ? "restricted" : "confidential", notes: [] };
  }
  // audit_events
  const e = ctx.requireEntity();
  const rows = await ctx.q<Record<string, unknown>>("SELECT occurred_at, actor_name, actor_type, action, object_type, object_id, summary, outcome, reason FROM audit_events WHERE (legal_entity_id = $1 OR legal_entity_id IS NULL) ORDER BY occurred_at DESC LIMIT 5000", [e.id]);
  return { columns: ["occurred_at", "actor_name", "actor_type", "action", "object_type", "object_id", "summary", "outcome", "reason"], headers: ["Thời điểm", "Người thực hiện", "Loại", "Hành động", "Đối tượng", "Mã đối tượng", "Tóm tắt (đã che)", "Kết quả", "Lý do"], rows: rows.map((r) => ({ ...r, occurred_at: iso(r.occurred_at), summary: redactPii(String(r.summary ?? "")), reason: r.reason ? redactPii(String(r.reason)) : "" })), suppressed: 0, classification: "restricted", notes: [] };
}

async function markExport(deps: RuntimeDeps, job: ClaimedJob, exportId: string, status: "running" | "failed", note?: string) {
  await deps.db.tenantTx(job.tenant_id, (q) => q.query("UPDATE report_exports SET status = $2, watermark = COALESCE($3, watermark) WHERE id = $1 AND status IN ('queued','running')", [exportId, status, note ?? null]));
}

/** Handler job xuất báo cáo. Export: tái kiểm tra quyền/phạm vi, dựng tệp, ghi trong một transaction sau khi kiểm tra fence. */
export async function runReportExport(deps: RuntimeDeps, job: ClaimedJob): Promise<JobOutcome> {
  const exportId = String(job.payload.export_id ?? "");
  const ex = (await deps.db.tq<{ id: string; kind: ReportKind; filters: Record<string, any>; include_salary: boolean; status: string; created_by: string; expires_at: string }>(job.tenant_id, "SELECT id, kind, filters, include_salary, status, created_by, expires_at::text FROM report_exports WHERE id = $1", [exportId]))[0];
  if (!ex) return { state: "failed", error: "Không tìm thấy yêu cầu xuất" };
  if (ex.status !== "queued" && ex.status !== "running") return { state: "done", result: { export_id: ex.id, status: ex.status, skipped: true } };
  let ctx: Ctx;
  try {
    ctx = await ctxForJob(deps, job);
    assertReportPermission(ctx, ex.kind, ex.include_salary);
  } catch (e) {
    await markExport(deps, job, ex.id, "failed");
    return { state: "invalid_scope", error: `Quyền của người yêu cầu đã thay đổi: ${(e as Error).message}` };
  }
  await markExport(deps, job, ex.id, "running");
  let built: Built;
  try {
    built = await buildReport(ctx, ex.kind, { period: ex.filters.period, unit_id: ex.filters.unit_id ?? null, include_salary: ex.include_salary });
  } catch (e) {
    await markExport(deps, job, ex.id, "failed");
    if (e instanceof DomainError && (e.code === "SCOPE_DENIED" || e.code === "NOT_FOUND")) return { state: "invalid_scope", error: e.message };
    throw e;
  }
  const wm = watermark(ctx, ex.id);
  const body = toCsv(built.rows, built.columns, built.headers);
  const content = `${toCsv([{ w: wm }], ["w"], ["Watermark"])}\n${body}${built.notes.length ? `\n${built.notes.map((n) => toCsv([{ n }], ["n"], ["Ghi chú"]).split("\n")[1]).join("\n")}` : ""}`;
  const checksum = `sha256:${sha256(content)}`;
  // Fence: worker cũ hết lease không ghi đè kết quả (T110)
  if (!(await stillOwns(deps, job))) return { state: "failed", error: "Mất quyền sở hữu job (lease hết hạn); không ghi kết quả" };
  const fileId = newId("fil");
  const blobId = newId("blb");
  await ctx.tx(async (q) => {
    const cur = (await q.query<{ status: string }>("SELECT status FROM report_exports WHERE id = $1", [ex.id])).rows[0];
    if (cur?.status !== "running") return;
    await q.query("INSERT INTO files (id, tenant_id, legal_entity_id, owner_type, owner_id, name, mime, size_bytes, checksum, classification, retention_policy, storage_key, scan_status, encrypted, expires_at, created_by, created_at) VALUES ($1,$2,$3,'report_export',$4,$5,'text/csv',$6,$7,$8,'export_short',$9,'skipped',true,$10,$11,$12)",
      [fileId, ctx.tenant.id, ctx.entity?.id ?? null, ex.id, `${ex.kind}-${String(ex.filters.period ?? "").replace("-", "")}-${ex.id.slice(-6)}.csv`, Buffer.byteLength(content), checksum, built.classification, `db:export_blobs/${blobId}`, ex.expires_at, ex.created_by, ctx.nowIso()]);
    await q.query("INSERT INTO export_blobs (id, tenant_id, file_id, content, sha256, created_at) VALUES ($1,$2,$3,$4,$5,$6)", [blobId, ctx.tenant.id, fileId, content, checksum, ctx.nowIso()]);
    await q.query("UPDATE report_exports SET status = 'ready', file_id = $2, watermark = $3, row_count = $4, suppressed_groups = $5 WHERE id = $1", [ex.id, fileId, wm, built.rows.length, built.suppressed]);
    await ctx.audit(q, { action: "report.export_ready", object_type: "report_export", object_id: ex.id, summary: `Tạo tệp ${KIND_LABEL[ex.kind]}: ${built.rows.length} dòng, gộp ${built.suppressed} nhóm nhỏ`, actor_type: "system" });
  });
  return { state: "done", result: { export_id: ex.id, file_id: fileId, row_count: built.rows.length, suppressed_groups: built.suppressed } };
}

registerJobHandler("export", "g7_report_export", runReportExport);

function exportView(r: Record<string, any>) {
  return { id: r.id, kind: r.kind, label: KIND_LABEL[r.kind as ReportKind] ?? r.kind, filters: r.filters, include_salary: r.include_salary, status: r.status, job_id: r.job_id, row_count: r.row_count, suppressed_groups: r.suppressed_groups, watermark: r.watermark, created_by: r.created_by, created_at: iso(r.created_at), expires_at: iso(r.expires_at) };
}

export async function registerReports(app: FastifyInstance, deps: ServerDeps) {
  const secret = deps.config.signedUrlSecret;

  app.post("/api/v1/report-jobs", async (req, reply) =>
    withIdempotency(req, reply, "POST /report-jobs", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const body = zReportJob.parse(req.body ?? {});
      assertReportPermission(ctx, body.kind, body.include_salary);
      if (body.include_salary || body.kind === "audit_events") ctx.requireStepUp();
      const period = body.period ?? defaultPeriod(ctx);
      if (body.unit_id) assertUnitInScope(ctx, await unitTree(ctx, periodEnd(period)), body.unit_id);
      const id = newId("rex");
      const filters = { period, unit_id: body.unit_id ?? null };
      const scopeHash = hashPayload({ mode: ctx.scope.mode, units: ctx.scope.unit_ids, employment: ctx.scope.employment_id, entity: e.id, roles: ctx.roles });
      const expires = new Date(ctx.now().getTime() + EXPORT_TTL_HOURS * 3_600_000).toISOString();
      return ctx.tx(async (q) => {
        await q.query("INSERT INTO report_exports (id, tenant_id, legal_entity_id, kind, filters, scope_hash, include_salary, status, created_by, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'queued',$8,$9,$10)", [id, ctx.tenant.id, e.id, body.kind, JSON.stringify(filters), scopeHash, body.include_salary, ctx.user.id, ctx.nowIso(), expires]);
        await ctx.audit(q, { action: "report.export_requested", object_type: "report_export", object_id: id, summary: `Yêu cầu xuất ${KIND_LABEL[body.kind]} kỳ ${period}${body.include_salary ? " (kèm lương, đã xác thực lại)" : ""}`, after: { kind: body.kind, filters } });
        const r = await acceptJob(reply, ctx, q, { queue: "export", kind: "g7_report_export", payload: { export_id: id }, dedupe_key: `g7_report:${id}` }, { export_id: id, expires_at: expires });
        await q.query("UPDATE report_exports SET job_id = $2 WHERE id = $1", [id, (r.body.data as { job_id: string }).job_id]);
        return r;
      });
    }, { required: true })
  );

  app.get("/api/v1/report-exports", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const rows = ctx.has("audit.read")
      ? await ctx.q("SELECT * FROM report_exports WHERE legal_entity_id = $1 ORDER BY created_at DESC LIMIT 50", [e.id])
      : await ctx.q("SELECT * FROM report_exports WHERE legal_entity_id = $1 AND created_by = $2 ORDER BY created_at DESC LIMIT 50", [e.id, ctx.user.id]);
    return sendOk(reply, rows.map((r) => ({ ...exportView(r), expired: new Date(r.expires_at).getTime() <= ctx.now().getTime(), mine: r.created_by === ctx.user.id })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Cấp URL tải ký ngắn hạn: chỉ người yêu cầu, quyền hiện tại vẫn đủ, tệp chưa hết hạn (T007). */
  app.post("/api/v1/report-exports/:id/download-url", async (req, reply) =>
    withIdempotency(req, reply, "POST /report-exports/:id/download-url", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const ex = (await ctx.q("SELECT * FROM report_exports WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!ex || ex.created_by !== ctx.user.id) throw new DomainError("NOT_FOUND");
      assertReportPermission(ctx, ex.kind, ex.include_salary);
      if (ex.include_salary || ex.kind === "audit_events") ctx.requireStepUp();
      if (new Date(ex.expires_at).getTime() <= ctx.now().getTime()) throw new DomainError("CONFLICT", "Tệp xuất đã hết hạn; hãy tạo báo cáo mới", { context: { expired: true } });
      if (ex.status !== "ready" || !ex.file_id) throw new DomainError("CONFLICT", "Tệp chưa sẵn sàng; chờ job hoàn tất", { context: { status: ex.status } });
      const sid = newId("sgu");
      const expires = new Date(ctx.now().getTime() + DOWNLOAD_TTL_MIN * 60_000).toISOString();
      const token = `${sid}.${hmac(secret, `${sid}|${expires}|${ctx.user.id}`)}`;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO signed_urls (id, tenant_id, file_id, created_by, purpose, expires_at, created_at) VALUES ($1,$2,$3,$4,'report_download',$5,$6)", [sid, ctx.tenant.id, ex.file_id, ctx.user.id, expires, ctx.nowIso()]);
        await ctx.audit(q, { action: "file.signed_url", object_type: "report_export", object_id: id, summary: `Cấp liên kết tải ${DOWNLOAD_TTL_MIN} phút` });
      });
      return { status: 200, body: { data: { url: `/api/v1/downloads/${token}`, expires_at: expires, single_use: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tải tệp: kiểm tra chữ ký, hạn, dùng một lần, người tải = người được cấp, quyền hiện tại (T007). */
  app.get("/api/v1/downloads/:token", async (req, reply) => {
    const ctx = req.ctx;
    const { token } = req.params as { token: string };
    const dot = token.indexOf(".");
    if (dot <= 0) throw new DomainError("NOT_FOUND");
    const sid = token.slice(0, dot);
    const su = (await ctx.q<{ id: string; file_id: string; created_by: string; expires_at: Date | string; used_at: Date | null }>("SELECT id, file_id, created_by, expires_at, used_at FROM signed_urls WHERE id = $1", [sid]))[0];
    if (!su) throw new DomainError("NOT_FOUND");
    const expIso = new Date(su.expires_at).toISOString();
    if (!safeEqual(token.slice(dot + 1), hmac(secret, `${sid}|${expIso}|${su.created_by}`))) throw new DomainError("NOT_FOUND");
    if (su.created_by !== ctx.user.id) throw new DomainError("NOT_FOUND");
    const deny = async (msg: string, context: Record<string, unknown>) => {
      await ctx.tx((q) => ctx.audit(q, { action: "file.download_denied", object_type: "file", object_id: su.file_id, summary: msg, outcome: "denied" }));
      throw new DomainError("SCOPE_DENIED", msg, { context });
    };
    if (new Date(su.expires_at).getTime() <= ctx.now().getTime()) await deny("Liên kết tải đã hết hạn; cấp lại liên kết mới (quyền sẽ được kiểm tra lại)", { expired: true });
    if (su.used_at) await deny("Liên kết tải đã được dùng; cấp lại liên kết mới", { used: true });
    const f = (await ctx.q<{ id: string; name: string; owner_id: string; storage_key: string; expires_at: Date | null }>("SELECT id, name, owner_id, storage_key, expires_at FROM files WHERE id = $1", [su.file_id]))[0];
    if (!f) throw new DomainError("NOT_FOUND");
    const ex = (await ctx.q("SELECT * FROM report_exports WHERE id = $1", [f.owner_id]))[0];
    if (!ex || (ctx.entity && ex.legal_entity_id !== ctx.entity.id)) throw new DomainError("NOT_FOUND");
    try {
      assertReportPermission(ctx, ex.kind, ex.include_salary);
    } catch (e) {
      await deny("Quyền hiện tại không còn đủ để tải tệp này", { reason: (e as Error).message });
    }
    if (f.expires_at && new Date(f.expires_at).getTime() <= ctx.now().getTime()) await deny("Tệp xuất đã hết hạn", { expired: true });
    const blob = (await ctx.q<{ content: string }>("SELECT content FROM export_blobs WHERE file_id = $1", [f.id]))[0];
    if (!blob) throw new DomainError("NOT_FOUND");
    await ctx.tx(async (q) => {
      await q.query("UPDATE signed_urls SET used_at = $2 WHERE id = $1 AND used_at IS NULL", [sid, ctx.nowIso()]);
      await ctx.audit(q, { action: "file.download", object_type: "report_export", object_id: ex.id, summary: `Tải tệp ${f.name}` });
    });
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${f.name}"`).status(200).send(`﻿${blob.content}`);
  });


}
