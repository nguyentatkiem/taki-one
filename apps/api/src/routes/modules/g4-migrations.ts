/**
 * S28 Redirect và chuyển đổi website (P07): kế hoạch (kind, backup, staging, owner, lịch), bảng redirect có kiểm tra
 * loop/chain/conflict/đích lỗi bằng analyzeRedirects (dry-run ghi check_status), nhập CSV mapping, tạo changeset
 * redirect.patch (risk do server tính; diện rộng/domain cần hai người duyệt khi tenant bật two_person_rule).
 * Rollback là changeset mới; không hứa SERP quay về.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { analyzeRedirects, computeRisk, newId, requirementFor } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { createChangeset } from "@taki/runtime";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { actorOf, assertVersion, gatewayCtx, siteFromQuery } from "../../lib/scope";
import type { Ctx, SiteInfo } from "../../context";
import { pathOf, projectMembers, scopedUrl, userNames } from "./g4-common";

interface PlanRow { id: string; project_id: string; site_id: string; name: string; kind: string; status: string; backup_ref: string | null; staging_url: string | null; owner_user_id: string | null; scheduled_at: Date | null; validation: Validation | null; rollout: unknown; risk: string; created_by: string; created_at: Date; updated_at: Date; version: number; target_host: string | null; changeset_ids: string[] }
interface RuleRow { id: string; plan_id: string; source: string; target: string; status_code: number; traffic_28d: number | null; backlinks: number | null; check_status: string; check_detail: string | null }
interface Validation { ran_at: string; rules_hash: string; plan_version?: number; loops: string[][]; chains: { start: string; hops: string[] }[]; conflicts: string[]; target_errors: { source: string; target: string; reason: string }[]; ok: boolean; warnings?: string[] }

const KINDS = ["redirect_batch", "domain_move", "url_restructure", "https", "cms_change"] as const;
const SITEWIDE_KINDS = ["domain_move", "https"];
const PLAN_COLS = "id, project_id, site_id, name, kind, status, backup_ref, staging_url, owner_user_id, scheduled_at, validation, rollout, risk, created_by, created_at, updated_at, version, target_host, changeset_ids";

const rulesHash = (rules: RuleRow[]) => `sha256:${sha256(JSON.stringify(rules.map((r) => [r.source, r.target, r.status_code]).sort()))}`;

async function loadPlan(ctx: Ctx, id: string): Promise<{ plan: PlanRow; site: SiteInfo }> {
  const plan = (await ctx.q<PlanRow>(`SELECT ${PLAN_COLS} FROM migration_plans WHERE id = $1`, [id]))[0];
  if (!plan || plan.project_id !== ctx.requireProject().id) throw new DomainError("NOT_FOUND");
  const site = await ctx.site(plan.site_id);
  return { plan, site };
}

async function loadRules(ctx: Ctx, planId: string): Promise<RuleRow[]> {
  return ctx.q<RuleRow>("SELECT id, plan_id, source, target, status_code, traffic_28d, backlinks, check_status, check_detail FROM redirect_rules WHERE plan_id = $1 ORDER BY id", [planId]);
}

/** Dry-run: loop, chain, conflict (analyzeRedirects) + đích lỗi theo inventory. Không ghi gì. */
async function analyze(ctx: Ctx, site: SiteInfo, rules: RuleRow[]) {
  const redirects = rules.filter((r) => r.status_code !== 410 && r.target);
  const a = analyzeRedirects(redirects.map((r) => ({ source: r.source, target: r.target })));
  const sources = new Set(rules.map((r) => r.source));
  const inv = await ctx.q<{ normalized_url: string; http_status: number | null; indexability: string }>("SELECT normalized_url, http_status, indexability FROM site_urls WHERE site_id = $1", [site.id]);
  const byUrl = new Map(inv.map((u) => [u.normalized_url, u]));
  const targetErrors: { source: string; target: string; reason: string }[] = [];
  for (const r of redirects) {
    if (sources.has(r.target)) continue; // đích tiếp tục redirect: thuộc chain/loop
    const t = byUrl.get(r.target);
    if (t && ((t.http_status ?? 0) >= 400 || t.indexability === "error")) targetErrors.push({ source: r.source, target: r.target, reason: `Đích trả HTTP ${t.http_status ?? "lỗi"}` });
    else if (t && t.indexability === "noindex") targetErrors.push({ source: r.source, target: r.target, reason: "Đích đang noindex" });
  }
  const loopSet = new Set(a.loops.flat());
  const chainSources = new Set(a.chains.flatMap((c) => [c.start, ...c.hops.slice(0, -1)]));
  const conflictSet = new Set(a.conflicts);
  const errSet = new Map(targetErrors.map((e) => [`${e.source}>${e.target}`, e.reason]));
  const notInInventory = redirects.filter((r) => !sources.has(r.target) && !byUrl.has(r.target)).map((r) => r.target);
  const perRule = rules.map((r) => {
    if (loopSet.has(r.source)) return { id: r.id, check_status: "loop", check_detail: `Vòng lặp: ${a.loops.find((l) => l.includes(r.source))!.map(pathOf).join(" → ")}` };
    if (conflictSet.has(r.source)) return { id: r.id, check_status: "conflict", check_detail: `Cùng nguồn ${pathOf(r.source)} trỏ tới nhiều đích: ${rules.filter((x) => x.source === r.source).map((x) => pathOf(x.target)).join(", ")}` };
    if (errSet.has(`${r.source}>${r.target}`)) return { id: r.id, check_status: "target_error", check_detail: errSet.get(`${r.source}>${r.target}`)! };
    if (chainSources.has(r.source) || sources.has(r.target)) {
      const c = a.chains.find((x) => x.start === r.source || x.hops.includes(r.source)) ?? null;
      return { id: r.id, check_status: "chain", check_detail: c ? `Chuỗi ${c.hops.length} bước: ${[c.start, ...c.hops].map(pathOf).join(" → ")}; nên trỏ thẳng đích cuối` : `Đích ${pathOf(r.target)} tiếp tục redirect` };
    }
    return { id: r.id, check_status: "ok", check_detail: byUrl.has(r.target) || r.status_code === 410 ? "Hợp lệ" : "Hợp lệ về cấu trúc; đích chưa có trong inventory, cần crawl xác minh" };
  });
  const hops = a.chains.map((c) => c.hops.length);
  return {
    loops: a.loops,
    chains: a.chains,
    conflicts: a.conflicts,
    target_errors: targetErrors,
    per_rule: perRule,
    not_in_inventory: [...new Set(notInInventory)],
    stats: { rules: rules.length, ok: perRule.filter((x) => x.check_status === "ok").length, longest_chain: hops.length ? Math.max(...hops) : rules.length ? 1 : 0, avg_hops: redirects.length ? Math.round(((redirects.length - a.chains.length + hops.reduce((s, h) => s + h, 0)) / redirects.length) * 10) / 10 : null, permanent_share: rules.length ? rules.filter((r) => [301, 308].includes(r.status_code)).length / rules.length : null },
    ok: a.loops.length === 0 && a.conflicts.length === 0 && targetErrors.length === 0
  };
}

function riskFor(plan: PlanRow, ruleCount: number) {
  const sitewide = SITEWIDE_KINDS.includes(plan.kind);
  return computeRisk("redirect.patch", { url_count: Math.max(1, ruleCount), sitewide });
}

const zPlanFields = {
  name: z.string().trim().min(3).max(200),
  backup_ref: z.string().trim().min(3).max(200).nullable().optional(),
  staging_url: z.string().trim().url().max(500).nullable().optional(),
  owner_user_id: z.string().min(1).max(80).nullable().optional(),
  scheduled_at: z.string().datetime({ offset: true }).nullable().optional(),
  target_host: z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, "Host không hợp lệ").max(200).nullable().optional()
};

function parseCsv(csv: string): { rows: { line: number; cells: string[] }[] } {
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/);
  const rows: { line: number; cells: string[] }[] = [];
  lines.forEach((l, i) => {
    const t = l.trim();
    if (!t || t.startsWith("#")) return;
    const sep = t.includes(";") && !t.includes(",") ? ";" : ",";
    rows.push({ line: i + 1, cells: t.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, "$1")) });
  });
  return { rows };
}

export async function registerMigrations(app: FastifyInstance) {
  app.get("/api/v1/migrations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("migration.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const plans = await ctx.q<PlanRow>(`SELECT ${PLAN_COLS} FROM migration_plans WHERE project_id = $1 AND site_id = $2 ORDER BY updated_at DESC`, [p.id, site.id]);
    const counts = plans.length ? await ctx.q<{ plan_id: string; check_status: string; n: number }>("SELECT plan_id, check_status, count(*)::int AS n FROM redirect_rules WHERE plan_id = ANY($1) GROUP BY plan_id, check_status", [plans.map((x) => x.id)]) : [];
    const names = await userNames(ctx, plans.flatMap((x) => [x.owner_user_id, x.created_by]));
    return sendOk(reply, {
      items: plans.map((x) => {
        const c = counts.filter((k) => k.plan_id === x.id);
        const total = c.reduce((s, k) => s + k.n, 0);
        return { id: x.id, name: x.name, kind: x.kind, status: x.status, risk: riskFor(x, total), owner_name: x.owner_user_id ? names.get(x.owner_user_id) ?? x.owner_user_id : null, scheduled_at: iso(x.scheduled_at), updated_at: iso(x.updated_at), rules: total, check_counts: Object.fromEntries(c.map((k) => [k.check_status, k.n])), version: x.version };
      }),
      kinds: KINDS,
      can: { manage: ctx.has("migration.manage"), changeset: ctx.has("migration.manage") && ctx.has("publish.request") }
    }, ctx.meta({ site_id: site.id }));
  });

  app.get("/api/v1/migrations/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("migration.read");
    const { plan, site } = await loadPlan(ctx, (req.params as { id: string }).id);
    const rules = await loadRules(ctx, plan.id);
    const live = await analyze(ctx, site, rules);
    const hash = rulesHash(rules);
    const current = plan.validation?.rules_hash === hash;
    const csIds = plan.changeset_ids ?? [];
    const changesets = csIds.length ? await ctx.q<{ id: string; operation: string; title: string; risk: string; status: string; created_at: Date; payload_hash: string; after_payload: { rollback_of?: string } }>("SELECT id, operation, title, risk, status, created_at, payload_hash, after_payload FROM changesets WHERE id = ANY($1) ORDER BY created_at DESC", [csIds]) : [];
    const names = await userNames(ctx, [plan.owner_user_id, plan.created_by]);
    const inv = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM site_urls WHERE site_id = $1", [site.id]);
    const risk = riskFor(plan, rules.length);
    const approved = changesets.some((c) => !c.after_payload?.rollback_of && ["approved", "queued", "executing", "succeeded"].includes(c.status));
    const blockers: string[] = [];
    if (!rules.length) blockers.push("Chưa có mapping redirect");
    if (!current) blockers.push("Chưa mô phỏng trên bản mapping hiện tại");
    else if (!plan.validation?.ok) blockers.push("Mô phỏng còn vòng lặp, xung đột hoặc đích lỗi");
    if (!plan.backup_ref) blockers.push("Thiếu bản sao lưu cấu hình trước khi chuyển");
    if (changesets.some((c) => !c.after_payload?.rollback_of && !["cancelled", "failed", "invalidated"].includes(c.status))) blockers.push("Đã có changeset redirect đang xử lý cho kế hoạch này");
    const stages = [
      { key: "inventory", label: "Inventory", detail: `${inv[0].n} URL trong inventory`, done: inv[0].n > 0 },
      { key: "map", label: "Map", detail: `${rules.length} quy tắc`, done: rules.length > 0 },
      { key: "validate", label: "Validate", detail: current ? (plan.validation?.ok ? "Mô phỏng đạt" : "Mô phỏng còn lỗi") : "Cần mô phỏng lại", done: current && Boolean(plan.validation?.ok) },
      { key: "approve", label: "Approve", detail: changesets.length ? `Changeset ${changesets[0].status}` : "Chưa tạo changeset", done: approved },
      { key: "monitor", label: "Monitor", detail: plan.status === "completed" ? "Đã hoàn tất, theo dõi sau chuyển" : "Sau khi triển khai", done: plan.status === "completed" }
    ];
    return sendOk(reply, {
      plan: { ...plan, scheduled_at: iso(plan.scheduled_at), created_at: iso(plan.created_at), updated_at: iso(plan.updated_at), owner_name: plan.owner_user_id ? names.get(plan.owner_user_id) ?? plan.owner_user_id : null, created_by_name: names.get(plan.created_by) ?? plan.created_by },
      rules: rules.map((r) => ({ ...r, source_path: pathOf(r.source), target_path: r.target ? pathOf(r.target) : null, live_check: live.per_rule.find((x) => x.id === r.id) ?? null })),
      analysis: live,
      validation: plan.validation ? { ...plan.validation, current } : null,
      rules_hash: hash,
      stages,
      risk,
      sitewide: SITEWIDE_KINDS.includes(plan.kind),
      approval_requirement: requirementFor(risk, { twoPersonForCritical: ctx.tenant.two_person_rule }),
      two_person_rule: ctx.tenant.two_person_rule,
      blockers,
      changesets: changesets.map((c) => ({ id: c.id, operation: c.operation, title: c.title, risk: c.risk, status: c.status, created_at: iso(c.created_at), payload_hash: c.payload_hash, rollback_of: c.after_payload?.rollback_of ?? null })),
      staging_checks: { available: false, reason: plan.staging_url ? `Chưa có kiểm tra staging tự động: người phụ trách kiểm ${plan.staging_url} theo danh sách cố định và ghi kết quả` : "Chưa khai báo staging URL" },
      members: ctx.has("migration.manage") ? await projectMembers(ctx, ["technical_seo", "developer", "seo_lead", "owner"]) : [],
      notes: ["Redirect, canonical, robots và đổi domain là thay đổi rủi ro cao", "Rollback là changeset mới dựa trên backup; không bảo đảm thứ hạng hay traffic quay về như trước"],
      can: { manage: ctx.has("migration.manage"), changeset: ctx.has("migration.manage") && ctx.has("publish.request") }
    }, ctx.meta({ site_id: site.id, data_through: plan.validation?.ran_at?.slice(0, 10) ?? null, freshness: current ? "fresh" : plan.validation ? "stale" : "unknown", completeness: "complete" }));
  });

  app.post("/api/v1/migrations", async (req, reply) =>
    withIdempotency(req, reply, "POST /migrations", async () => {
      const ctx = req.ctx;
      ctx.require("migration.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ site_id: z.string().min(1), kind: z.enum(KINDS), ...zPlanFields }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      if (body.owner_user_id && !(await projectMembers(ctx)).some((m) => m.id === body.owner_user_id)) throw new DomainError("VALIDATION_FAILED", "Owner không thuộc dự án", { fieldErrors: { owner_user_id: "Chọn thành viên dự án" } });
      if (body.kind === "domain_move" && !body.target_host) throw new DomainError("VALIDATION_FAILED", "Đổi domain cần host đích", { fieldErrors: { target_host: "Bắt buộc khi đổi domain" } });
      const id = newId("mig");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO migration_plans (id, tenant_id, project_id, site_id, name, kind, status, backup_ref, staging_url, owner_user_id, scheduled_at, risk, created_by, created_at, updated_at, version, target_host, changeset_ids) VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11,$12,$13,$13,1,$14,'[]'::jsonb)", [id, ctx.tenant.id, p.id, site.id, body.name, body.kind, body.backup_ref ?? null, body.staging_url ?? null, body.owner_user_id ?? null, body.scheduled_at ?? null, SITEWIDE_KINDS.includes(body.kind) ? "critical" : "high", ctx.user.id, now, body.target_host ?? null]);
        await ctx.audit(q, { action: "migration.create", object_type: "migration_plan", object_id: id, summary: `Tạo kế hoạch ${body.kind}: ${body.name}` });
      });
      return { status: 201, body: { data: { id, status: "draft", version: 1 }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.patch("/api/v1/migrations/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /migrations/:id", async () => {
      const ctx = req.ctx;
      ctx.require("migration.manage");
      const body = z.strictObject({ expected_version: z.number().int().min(1), ...zPlanFields, name: zPlanFields.name.optional() }).parse(req.body ?? {});
      const { plan, site } = await loadPlan(ctx, (req.params as { id: string }).id);
      assertVersion(plan.version, body.expected_version, "Kế hoạch migration");
      if (["completed", "rolled_back"].includes(plan.status)) throw new DomainError("CONFLICT", `Kế hoạch đã ${plan.status}: không sửa`);
      if (body.owner_user_id && !(await projectMembers(ctx)).some((m) => m.id === body.owner_user_id)) throw new DomainError("VALIDATION_FAILED", "Owner không thuộc dự án", { fieldErrors: { owner_user_id: "Chọn thành viên dự án" } });
      const next = { name: body.name ?? plan.name, backup_ref: body.backup_ref === undefined ? plan.backup_ref : body.backup_ref, staging_url: body.staging_url === undefined ? plan.staging_url : body.staging_url, owner_user_id: body.owner_user_id === undefined ? plan.owner_user_id : body.owner_user_id, scheduled_at: body.scheduled_at === undefined ? iso(plan.scheduled_at) : body.scheduled_at, target_host: body.target_host === undefined ? plan.target_host : body.target_host };
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE migration_plans SET name = $3, backup_ref = $4, staging_url = $5, owner_user_id = $6, scheduled_at = $7, target_host = $8, updated_at = $9, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [plan.id, body.expected_version, next.name, next.backup_ref, next.staging_url, next.owner_user_id, next.scheduled_at, next.target_host, ctx.nowIso()]);
        if (!r.rows[0]) throw new DomainError("VERSION_CONFLICT", "Kế hoạch vừa được người khác sửa");
        await ctx.audit(q, { action: "migration.update", object_type: "migration_plan", object_id: plan.id, summary: `Cập nhật kế hoạch ${plan.name}`, before: { backup_ref: plan.backup_ref, staging_url: plan.staging_url, owner_user_id: plan.owner_user_id, scheduled_at: iso(plan.scheduled_at) }, after: next });
      });
      return { status: 200, body: { data: { id: plan.id, version: plan.version + 1 }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/migrations/:id/rules/import", async (req, reply) =>
    withIdempotency(req, reply, "POST /migrations/:id/rules/import", async () => {
      const ctx = req.ctx;
      ctx.require("migration.manage");
      const body = z.strictObject({ expected_version: z.number().int().min(1), csv: z.string().min(3).max(200_000), mode: z.enum(["append", "replace"]) }).parse(req.body ?? {});
      const { plan, site } = await loadPlan(ctx, (req.params as { id: string }).id);
      assertVersion(plan.version, body.expected_version, "Kế hoạch migration");
      if (["completed", "rolled_back"].includes(plan.status)) throw new DomainError("CONFLICT", `Kế hoạch đã ${plan.status}: không nhập thêm`);
      const { rows } = parseCsv(body.csv);
      const header = rows[0] && /source|nguon|old/i.test(rows[0].cells[0] ?? "") ? rows.shift() : null;
      void header;
      if (!rows.length) throw new DomainError("VALIDATION_FAILED", "CSV không có dòng mapping", { fieldErrors: { csv: "Cần ít nhất 1 dòng source,target" } });
      if (rows.length > 2000) throw new DomainError("VALIDATION_FAILED", "Tối đa 2.000 dòng mỗi lần nhập", { fieldErrors: { csv: `Có ${rows.length} dòng` } });
      const extraHosts = plan.target_host ? [plan.target_host] : [];
      const errors: { line: number; error: string }[] = [];
      const parsed: { source: string; target: string; status_code: number; traffic_28d: number | null; backlinks: number | null }[] = [];
      const intOrNull = (s: string | undefined) => (s === undefined || s === "" ? null : /^\d+$/.test(s) ? Number(s) : NaN);
      for (const r of rows) {
        const [src, tgt, code, traffic, backlinks] = r.cells;
        try {
          const status = code ? Number(code) : 301;
          if (![301, 302, 307, 308, 410].includes(status)) throw new Error(`Mã ${code} không hỗ trợ (301, 302, 307, 308, 410)`);
          const source = scopedUrl(site, src ?? "");
          const target = status === 410 ? "" : scopedUrl(site, tgt ?? "", extraHosts);
          const t = intOrNull(traffic);
          const b = intOrNull(backlinks);
          if (Number.isNaN(t) || Number.isNaN(b)) throw new Error("traffic_28d/backlinks phải là số nguyên không âm hoặc để trống");
          parsed.push({ source, target, status_code: status, traffic_28d: t, backlinks: b });
        } catch (e) {
          errors.push({ line: r.line, error: e instanceof DomainError ? `URL ngoài phạm vi an toàn: ${e.message}` : (e as Error).message });
        }
      }
      if (errors.length) throw new DomainError("VALIDATION_FAILED", `CSV có ${errors.length} dòng lỗi; không nhập dòng nào`, { fieldErrors: Object.fromEntries(errors.slice(0, 20).map((e) => [`line_${e.line}`, e.error])), context: { errors: errors.slice(0, 50) } });
      const total = await ctx.tx(async (q) => {
        if (body.mode === "replace") await q.query("DELETE FROM redirect_rules WHERE plan_id = $1", [plan.id]);
        for (const r of parsed) await q.query("INSERT INTO redirect_rules (id, tenant_id, plan_id, source, target, status_code, traffic_28d, backlinks, check_status, check_detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'unchecked',NULL)", [newId("rr"), ctx.tenant.id, plan.id, r.source, r.target, r.status_code, r.traffic_28d, r.backlinks]);
        const n = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM redirect_rules WHERE plan_id = $1", [plan.id])).rows[0].n;
        await q.query("UPDATE migration_plans SET status = 'draft', updated_at = $2, version = version + 1 WHERE id = $1", [plan.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "migration.import_rules", object_type: "migration_plan", object_id: plan.id, summary: `Nhập ${parsed.length} quy tắc redirect (${body.mode === "replace" ? "thay thế" : "bổ sung"}); cần mô phỏng lại` });
        return n;
      });
      return { status: 200, body: { data: { imported: parsed.length, total, version: plan.version + 1, note: "Cần mô phỏng lại trước khi tạo changeset" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/migrations/:id/validate", async (req, reply) =>
    withIdempotency(req, reply, "POST /migrations/:id/validate", async () => {
      const ctx = req.ctx;
      ctx.require("migration.manage");
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const { plan, site } = await loadPlan(ctx, (req.params as { id: string }).id);
      assertVersion(plan.version, body.expected_version, "Kế hoạch migration");
      const rules = await loadRules(ctx, plan.id);
      if (!rules.length) throw new DomainError("VALIDATION_FAILED", "Chưa có quy tắc redirect để mô phỏng");
      const a = await analyze(ctx, site, rules);
      const now = ctx.nowIso();
      const validation: Validation = { ran_at: now, rules_hash: rulesHash(rules), plan_version: plan.version + 1, loops: a.loops, chains: a.chains, conflicts: a.conflicts, target_errors: a.target_errors, ok: a.ok, warnings: [...a.chains.map((c) => `Chuỗi ${c.hops.length} bước từ ${pathOf(c.start)}`), ...a.not_in_inventory.map((u) => `Đích ${pathOf(u)} chưa có trong inventory`)] };
      await ctx.tx(async (q) => {
        for (const r of a.per_rule) await q.query("UPDATE redirect_rules SET check_status = $2, check_detail = $3 WHERE id = $1", [r.id, r.check_status, r.check_detail]);
        const u = await q.query("UPDATE migration_plans SET validation = $3, status = CASE WHEN status IN ('draft','validated') THEN $4 ELSE status END, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [plan.id, body.expected_version, JSON.stringify(validation), a.ok ? "validated" : "draft", now]);
        if (!u.rows[0]) throw new DomainError("VERSION_CONFLICT", "Kế hoạch vừa được người khác sửa");
        await ctx.audit(q, { action: "migration.validate", object_type: "migration_plan", object_id: plan.id, summary: `Mô phỏng ${rules.length} quy tắc: ${a.loops.length} vòng lặp, ${a.chains.length} chuỗi, ${a.conflicts.length} xung đột, ${a.target_errors.length} đích lỗi (dry-run, không ghi website)` });
      });
      return { status: 200, body: { data: { ...validation, per_rule: a.per_rule, stats: a.stats, not_in_inventory: a.not_in_inventory, version: plan.version + 1, dry_run: true }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/migrations/:id/changeset", async (req, reply) =>
    withIdempotency(req, reply, "POST /migrations/:id/changeset", async () => {
      const ctx = req.ctx;
      ctx.require("migration.manage", "publish.request");
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const { plan, site } = await loadPlan(ctx, (req.params as { id: string }).id);
      assertVersion(plan.version, body.expected_version, "Kế hoạch migration");
      const rules = await loadRules(ctx, plan.id);
      const hash = rulesHash(rules);
      if (!rules.length) throw new DomainError("HARD_BLOCKER", "Chưa có mapping redirect");
      if (plan.validation?.rules_hash !== hash) throw new DomainError("HARD_BLOCKER", "Mapping đã đổi hoặc chưa mô phỏng: chạy mô phỏng trước khi duyệt đợt");
      if (!plan.validation.ok) throw new DomainError("HARD_BLOCKER", `Mô phỏng còn ${plan.validation.loops.length} vòng lặp, ${plan.validation.conflicts.length} xung đột, ${plan.validation.target_errors.length} đích lỗi: không tạo đợt`, { context: { loops: plan.validation.loops, conflicts: plan.validation.conflicts, target_errors: plan.validation.target_errors } });
      if (!plan.backup_ref) throw new DomainError("HARD_BLOCKER", "Thiếu bản sao lưu cấu hình trước khi chuyển");
      const csIds = plan.changeset_ids ?? [];
      if (csIds.length) {
        const open = await ctx.q<{ id: string; status: string; after_payload: { rollback_of?: string } }>("SELECT id, status, after_payload FROM changesets WHERE id = ANY($1)", [csIds]);
        const busy = open.find((c) => !c.after_payload?.rollback_of && !["cancelled", "failed", "invalidated"].includes(c.status));
        if (busy) throw new DomainError("CONFLICT", `Đã có changeset ${busy.id} (${busy.status}) cho kế hoạch này`);
      }
      const sitewide = SITEWIDE_KINDS.includes(plan.kind);
      const cs = await ctx.tx(async (q) => {
        const c = await createChangeset(q, gatewayCtx(ctx), actorOf(ctx), {
          site_id: site.id,
          operation: "redirect.patch",
          title: `Đợt redirect: ${plan.name} (${rules.length} quy tắc)`,
          target_ids: rules.map((r) => r.id),
          scope_urls: rules.map((r) => r.source).slice(0, 500),
          before_snapshot: { backup_ref: plan.backup_ref, plan_version: plan.version },
          after_payload: { plan_id: plan.id, kind: plan.kind, rules_hash: hash, backup_ref: plan.backup_ref, rules: rules.map((r) => ({ source: r.source, target: r.target, status_code: r.status_code })), monitor: "Theo dõi lỗi 4xx/5xx, index observations và traffic URL cũ/mới sau triển khai" },
          mode: "execute",
          sitewide
        });
        await q.query("UPDATE migration_plans SET changeset_ids = changeset_ids || $2::jsonb, risk = $3, updated_at = $4, version = version + 1 WHERE id = $1", [plan.id, JSON.stringify([c.id]), c.risk, ctx.nowIso()]);
        await ctx.audit(q, { action: "migration.changeset", object_type: "migration_plan", object_id: plan.id, summary: `Tạo changeset ${c.id} redirect.patch ${rules.length} quy tắc, rủi ro ${c.risk}; chưa áp dụng` });
        return c;
      });
      return { status: 201, body: { data: { changeset_id: cs.id, risk: cs.risk, status: cs.status, approval_requirement: requirementFor(cs.risk, { twoPersonForCritical: ctx.tenant.two_person_rule }), href: `/publishing/${cs.id}`, version: plan.version + 1, note: "Changeset chưa áp dụng: cần preflight và người duyệt cấp cao (khác người tạo)" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/migrations/:id/rollback", async (req, reply) =>
    withIdempotency(req, reply, "POST /migrations/:id/rollback", async () => {
      const ctx = req.ctx;
      ctx.require("migration.manage", "publish.request");
      const body = z.strictObject({ expected_version: z.number().int().min(1), changeset_id: z.string().min(1), reason: z.string().trim().min(10).max(1000) }).parse(req.body ?? {});
      const { plan, site } = await loadPlan(ctx, (req.params as { id: string }).id);
      assertVersion(plan.version, body.expected_version, "Kế hoạch migration");
      if (!(plan.changeset_ids ?? []).includes(body.changeset_id)) throw new DomainError("NOT_FOUND", "Changeset không thuộc kế hoạch này");
      const orig = (await ctx.q<{ id: string; status: string; payload_hash: string; scope_urls: string[]; target_ids: string[]; after_payload: { rules?: { source: string; target: string; status_code: number }[]; rollback_of?: string } }>("SELECT id, status, payload_hash, scope_urls, target_ids, after_payload FROM changesets WHERE id = $1", [body.changeset_id]))[0];
      if (!orig || orig.after_payload?.rollback_of) throw new DomainError("CONFLICT", "Chỉ rollback changeset redirect gốc");
      if (!plan.backup_ref) throw new DomainError("HARD_BLOCKER", "Không có bản sao lưu để khôi phục");
      const cs = await ctx.tx(async (q) => {
        const c = await createChangeset(q, gatewayCtx(ctx), actorOf(ctx), {
          site_id: site.id,
          operation: "redirect.patch",
          title: `Rollback đợt redirect ${orig.id}: ${plan.name}`,
          target_ids: orig.target_ids.length ? orig.target_ids : [plan.id],
          scope_urls: orig.scope_urls,
          base_remote_hash: orig.payload_hash,
          before_snapshot: { rules: orig.after_payload?.rules ?? [] },
          after_payload: { rollback_of: orig.id, restore_backup_ref: plan.backup_ref, remove_rules: (orig.after_payload?.rules ?? []).map((r) => r.source), reason: body.reason, note: "Rollback kỹ thuật; không bảo đảm thứ hạng hay traffic quay về như trước" },
          mode: "execute",
          sitewide: SITEWIDE_KINDS.includes(plan.kind)
        });
        await q.query("UPDATE migration_plans SET changeset_ids = changeset_ids || $2::jsonb, updated_at = $3, version = version + 1 WHERE id = $1", [plan.id, JSON.stringify([c.id]), ctx.nowIso()]);
        await ctx.audit(q, { action: "migration.rollback_requested", object_type: "migration_plan", object_id: plan.id, summary: `Tạo changeset rollback ${c.id} cho ${orig.id}: ${body.reason}` });
        return c;
      });
      return { status: 201, body: { data: { changeset_id: cs.id, risk: cs.risk, status: cs.status, href: `/publishing/${cs.id}`, version: plan.version + 1, note: "Rollback là changeset mới, cần duyệt như thay đổi rủi ro cao; không hứa SERP quay về" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
