/**
 * G3 · M14 Cấu hình pipeline: giai đoạn, tiêu chí vào, xác suất quy ước, bắt buộc bước tiếp, lý do mất. Mỗi lần lưu tạo phiên bản
 * (pipeline_config_versions). Không xoá giai đoạn đang có cơ hội mở nếu chưa có kế hoạch chuyển (migration_plan).
 * Đổi xác suất chỉ áp dụng cho snapshot mới: KHÔNG viết lại forecast_snapshots hay lịch sử giai đoạn đã ghi.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zId, zPercent } from "@taki/contracts";
import { D, fold, newId, STAGE_CRITERIA } from "@taki/domain";
import { iso, money, sendOk } from "../../http";
import { opportunityVisibilitySql } from "../../lib/access";
import { membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import type { Ctx } from "../../context";
import { criteriaView, liteOf, loadStages, type StageRow } from "./g3-shared";

const CRITERIA_KEYS = Object.keys(STAGE_CRITERIA) as [string, ...string[]];

const zConfig = z.strictObject({
  expected_config_version: z.number().int().min(1),
  note: z.string().trim().min(5, "Ghi chú phiên bản tối thiểu 5 ký tự").max(500),
  require_next_action: z.boolean(),
  stages: z.array(z.strictObject({
    id: zId.optional(),
    name: z.string().trim().min(2, "Tên giai đoạn tối thiểu 2 ký tự").max(80),
    probability: zPercent,
    entry_criteria: z.array(z.enum(CRITERIA_KEYS)).max(8)
  })).min(1, "Cần ít nhất một giai đoạn mở").max(12),
  migration_plan: z.array(z.strictObject({ from_stage_id: zId, to_stage_id: zId.optional(), to_index: z.number().int().min(0).max(11).optional() })).max(24).optional()
});

const zReasonCreate = z.strictObject({
  code: z.string().trim().regex(/^[a-z][a-z0-9_]{1,39}$/, "Mã dạng chữ thường, số, gạch dưới (2-40 ký tự)"),
  label: z.string().trim().min(3).max(120),
  requires_competitor: z.boolean().default(false)
});
const zReasonPatch = z.strictObject({ label: z.string().trim().min(3).max(120).optional(), requires_competitor: z.boolean().optional(), active: z.boolean().optional(), position: z.number().int().min(0).max(999).optional() });

async function stageUsage(ctx: Ctx, stageIds: string[], visibleOnly: boolean): Promise<Map<string, { open: number; closed: number }>> {
  const m = new Map<string, { open: number; closed: number }>();
  if (!stageIds.length) return m;
  const params: unknown[] = [stageIds];
  const vis = visibleOnly ? ` AND ${opportunityVisibilitySql(ctx, "o", params)}` : "";
  const rows = await ctx.q<{ stage_id: string; status: string; n: number }>(`SELECT o.stage_id, o.status, count(*)::int AS n FROM opportunities o WHERE o.stage_id = ANY($1) AND o.is_test = false${vis} GROUP BY o.stage_id, o.status`, params);
  for (const r of rows) {
    const cur = m.get(r.stage_id) ?? { open: 0, closed: 0 };
    if (r.status === "open") cur.open += Number(r.n);
    else cur.closed += Number(r.n);
    m.set(r.stage_id, cur);
  }
  return m;
}

function slugKey(name: string, taken: Set<string>): string {
  const base = fold(name).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "stage";
  let k = base;
  let i = 2;
  while (taken.has(k)) k = `${base}_${i++}`;
  taken.add(k);
  return k;
}

async function lossReasons(ctx: Ctx, includeInactive: boolean) {
  const rows = await ctx.q<any>(`SELECT id, code, label, requires_competitor, active, position FROM loss_reasons ${includeInactive ? "" : "WHERE active"} ORDER BY position, label`);
  const params: unknown[] = [];
  const vis = opportunityVisibilitySql(ctx, "o", params);
  const used = await ctx.q<{ reason_code: string; n: number }>(`SELECT oc.reason_code, count(*)::int AS n FROM opportunity_closures oc JOIN opportunities o ON o.id = oc.opportunity_id WHERE oc.outcome = 'lost' AND oc.reason_code IS NOT NULL AND ${vis} GROUP BY oc.reason_code`, params);
  return rows.map((r) => ({ id: r.id, code: r.code, label: r.label, requires_competitor: r.requires_competitor, active: r.active, position: r.position, used_count: Number(used.find((u) => u.reason_code === r.code)?.n ?? 0), counts_in_win_rate: r.code !== "not_qualified" }));
}

export async function registerConfigRoutes(app: FastifyInstance) {
  /** Danh sách pipeline (cho bộ chọn ở M12/M14). */
  app.get("/api/v1/pipelines", async (req, reply) => {
    const ctx = req.ctx;
    if (!ctx.has("opportunity.read") && !ctx.has("pipeline.configure")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem pipeline");
    const rows = await ctx.q<any>("SELECT id, code, name, kind, require_next_action, config_version, updated_at FROM pipelines WHERE active ORDER BY code");
    const stages = await loadStages(ctx, rows.map((r) => r.id));
    return sendOk(reply, rows.map((p) => ({ id: p.id, code: p.code, name: p.name, kind: p.kind, require_next_action: p.require_next_action, config_version: p.config_version, updated_at: iso(p.updated_at), stage_count: stages.filter((s) => s.pipeline_id === p.id && s.active).length })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** M14: cấu hình hiện hành + số cơ hội đang dùng từng giai đoạn (đếm trên bản ghi đọc được) + lịch sử phiên bản + lý do mất. */
  app.get("/api/v1/pipelines/:id/config", async (req, reply) => {
    const ctx = req.ctx;
    if (!ctx.has("opportunity.read") && !ctx.has("pipeline.configure")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem cấu hình pipeline");
    const { id } = req.params as { id: string };
    const p = (await ctx.q<any>("SELECT id, code, name, kind, require_next_action, config_version, active, version, updated_at FROM pipelines WHERE id = $1", [id]))[0];
    if (!p) throw new DomainError("NOT_FOUND");
    const stages = await loadStages(ctx, [id]);
    const usage = await stageUsage(ctx, stages.map((s) => s.id), true);
    const versions = await ctx.q<any>("SELECT id, config_version, snapshot, note, migration_plan, created_by, created_at FROM pipeline_config_versions WHERE pipeline_id = $1 ORDER BY config_version DESC", [id]);
    const ms = await membersLite(ctx, versions.map((v) => v.created_by));
    return sendOk(reply, {
      pipeline: { id: p.id, code: p.code, name: p.name, kind: p.kind, require_next_action: p.require_next_action, config_version: p.config_version, version: p.version, updated_at: iso(p.updated_at) },
      stages: stages.filter((s) => s.active).map((s) => ({ id: s.id, key: s.key, name: s.name, position: s.position, probability: s.probability, entry_criteria: s.entry_criteria, entry_criteria_view: criteriaView(s.entry_criteria), is_won: s.is_won, is_lost: s.is_lost, in_use: usage.get(s.id) ?? { open: 0, closed: 0 } })),
      retired_stages: stages.filter((s) => !s.active).map((s) => ({ id: s.id, name: s.name, retired_at: s.retired_at })),
      criteria_catalog: Object.entries(STAGE_CRITERIA).map(([key, label]) => ({ key, label })),
      versions: versions.map((v) => ({ id: v.id, config_version: v.config_version, note: v.note, created_by: liteOf(ms, v.created_by), created_at: iso(v.created_at), migration_plan: v.migration_plan ?? null, stages: (v.snapshot?.stages ?? []).map((s: any) => ({ name: s.name, probability: s.probability, entry_criteria: s.entry_criteria ?? [] })), effective_from: v.snapshot?.effective_from ?? iso(v.created_at) })),
      loss_reasons: await lossReasons(ctx, true),
      can_configure: ctx.has("pipeline.configure"),
      counts_scope: ctx.scope === "tenant" ? "Toàn doanh nghiệp" : "Trong phạm vi bạn được xem"
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: ctx.scope === "tenant" ? "complete" : "partial", definition_version: `pipeline_config_v${p.config_version}`, warnings: ["Thay xác suất chỉ áp dụng cho snapshot mới; không viết lại dự báo đã chốt"] }));
  });

  /** Lưu phiên bản cấu hình (quyền pipeline.configure). */
  app.put("/api/v1/pipelines/:id/config", async (req, reply) =>
    withIdempotency(req, reply, "PUT /pipelines/:id/config", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      ctx.require("pipeline.configure");
      const b = zConfig.parse(req.body ?? {});
      const p = (await ctx.q<any>("SELECT id, name, config_version, require_next_action, version FROM pipelines WHERE id = $1 AND active", [id]))[0];
      if (!p) throw new DomainError("NOT_FOUND");
      if (Number(p.config_version) !== b.expected_config_version) throw new DomainError("VERSION_CONFLICT", `Cấu hình đã có phiên bản mới (${p.config_version}). Tải lại rồi lưu lại thay đổi.`, { currentVersion: Number(p.config_version), context: { current_config_version: Number(p.config_version) } });
      const stages = await loadStages(ctx, [id]);
      const active = stages.filter((s) => s.active);
      const openExisting = active.filter((s) => !s.is_won && !s.is_lost);
      const fe: Record<string, string> = {};
      const seen = new Set<string>();
      b.stages.forEach((s, i) => {
        if (s.id) {
          if (!openExisting.some((x) => x.id === s.id)) fe[`stages.${i}.id`] = "Giai đoạn không thuộc pipeline hoặc là Thắng/Mất";
          if (seen.has(s.id)) fe[`stages.${i}.id`] = "Trùng giai đoạn";
          seen.add(s.id);
        }
        if (D(s.probability).gte(100)) fe[`stages.${i}.probability`] = "Giai đoạn mở phải dưới 100%";
      });
      const names = b.stages.map((s) => fold(s.name));
      names.forEach((n, i) => { if (names.indexOf(n) !== i) fe[`stages.${i}.name`] = "Trùng tên giai đoạn"; });
      if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Cấu hình giai đoạn chưa hợp lệ", { fieldErrors: fe });
      const removed = openExisting.filter((s) => !seen.has(s.id));
      // Đếm toàn bộ cơ hội mở (toàn vẹn dữ liệu, không lọc theo người xem)
      const usage = await stageUsage(ctx, removed.map((s) => s.id), false);
      const plan = b.migration_plan ?? [];
      const resolved: { from_stage_id: string; from_name: string; to_stage_id: string | null; to_index: number | null; to_name: string; open_count: number }[] = [];
      const inUse: { stage_id: string; name: string; open_count: number }[] = [];
      for (const s of removed) {
        const n = usage.get(s.id)?.open ?? 0;
        if (!n) continue;
        const m = plan.find((x) => x.from_stage_id === s.id);
        if (!m || (m.to_stage_id === undefined && m.to_index === undefined)) {
          inUse.push({ stage_id: s.id, name: s.name, open_count: n });
          continue;
        }
        if (m.to_stage_id !== undefined) {
          const t = b.stages.find((x) => x.id === m.to_stage_id);
          if (!t) throw new DomainError("VALIDATION_FAILED", `Kế hoạch chuyển của "${s.name}" trỏ tới giai đoạn không còn trong cấu hình mới`, { fieldErrors: { migration_plan: "Đích không hợp lệ" } });
          resolved.push({ from_stage_id: s.id, from_name: s.name, to_stage_id: m.to_stage_id, to_index: null, to_name: t.name, open_count: n });
        } else {
          const t = b.stages[m.to_index!];
          if (!t) throw new DomainError("VALIDATION_FAILED", `Kế hoạch chuyển của "${s.name}" trỏ tới vị trí không tồn tại`, { fieldErrors: { migration_plan: "Đích không hợp lệ" } });
          resolved.push({ from_stage_id: s.id, from_name: s.name, to_stage_id: t.id ?? null, to_index: m.to_index!, to_name: t.name, open_count: n });
        }
      }
      if (inUse.length) throw new DomainError("VALIDATION_FAILED", `Không xoá giai đoạn đang có cơ hội mở khi chưa có kế hoạch chuyển: ${inUse.map((x) => `${x.name} (${x.open_count})`).join(", ")}`, { fieldErrors: { migration_plan: "Cần kế hoạch chuyển cho giai đoạn đang dùng" }, context: { stages_in_use: inUse } });
      const now = ctx.nowIso();
      const newVersion = Number(p.config_version) + 1;
      const before = { require_next_action: p.require_next_action, stages: active.map((s) => ({ id: s.id, name: s.name, probability: s.probability, entry_criteria: s.entry_criteria, position: s.position })) };
      const moved: { id: string; owner_id: string }[] = [];
      const result = await ctx.tx(async (q) => {
        const lock = await q.query<any>("UPDATE pipelines SET config_version = config_version + 1, require_next_action = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND config_version = $2 RETURNING config_version", [id, b.expected_config_version, b.require_next_action, now]);
        if (!lock.rows[0]) throw new DomainError("VERSION_CONFLICT", "Cấu hình vừa được người khác lưu. Tải lại rồi lưu lại thay đổi.", { currentVersion: newVersion });
        const taken = new Set(stages.map((s) => s.key));
        const idsByIndex: string[] = [];
        for (let i = 0; i < b.stages.length; i++) {
          const s = b.stages[i];
          if (s.id) {
            await q.query("UPDATE pipeline_stages SET name = $2, probability = $3, entry_criteria = $4, position = $5, version = version + 1 WHERE id = $1", [s.id, s.name, s.probability, s.entry_criteria, i + 1]);
            idsByIndex.push(s.id);
          } else {
            const sid = newId("stg");
            await q.query("INSERT INTO pipeline_stages (id, tenant_id, pipeline_id, key, name, position, probability, entry_criteria, exit_note, is_won, is_lost, active, retired_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,false,false,true,NULL,1)", [sid, ctx.tenant.id, id, slugKey(s.name, taken), s.name, i + 1, s.probability, s.entry_criteria]);
            idsByIndex.push(sid);
          }
        }
        let pos = b.stages.length;
        for (const t of active.filter((s) => s.is_won || s.is_lost).sort((a, c) => a.position - c.position)) await q.query("UPDATE pipeline_stages SET position = $2 WHERE id = $1", [t.id, ++pos]);
        for (const s of removed) await q.query("UPDATE pipeline_stages SET active = false, retired_at = $2, position = $3, version = version + 1 WHERE id = $1", [s.id, now, 100 + s.position]);
        for (const m of resolved) {
          const to = m.to_stage_id ?? idsByIndex[m.to_index!];
          m.to_stage_id = to;
          const target = b.stages.find((x, i) => (x.id ?? idsByIndex[i]) === to)!;
          const rows = (await q.query<any>("UPDATE opportunities SET stage_id = $2, stage_entered_at = $3, updated_at = $3, version = version + 1 WHERE stage_id = $1 AND status = 'open' RETURNING id, version, amount, owner_id", [m.from_stage_id, to, now])).rows;
          for (const o of rows) {
            moved.push({ id: o.id, owner_id: o.owner_id });
            await q.query("INSERT INTO opportunity_stage_history (id, tenant_id, opportunity_id, from_stage_id, to_stage_id, amount, probability, changed_by, changed_at, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("osh"), ctx.tenant.id, o.id, m.from_stage_id, to, o.amount, target.probability, ctx.member.id, now, `Chuyển theo cấu hình pipeline phiên bản ${newVersion}`]);
            await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: o.id, aggregate_version: Number(o.version), type: "OpportunityStageChanged", payload: { opportunity_id: o.id, from_stage_id: m.from_stage_id, to_stage_id: to, opportunity_version: Number(o.version), reason: "pipeline_config" } });
          }
        }
        const after = (await q.query<any>("SELECT id, key, name, position, probability::text AS probability, entry_criteria, is_won, is_lost FROM pipeline_stages WHERE pipeline_id = $1 AND active ORDER BY position", [id])).rows.map((s) => ({ ...s, probability: money(s.probability) }));
        const snapshot = { stages: after, require_next_action: b.require_next_action, effective_from: now, approved_by: ctx.member.id };
        await q.query("INSERT INTO pipeline_config_versions (id, tenant_id, pipeline_id, config_version, snapshot, note, migration_plan, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [newId("pcv"), ctx.tenant.id, id, newVersion, JSON.stringify(snapshot), b.note, resolved.length ? JSON.stringify(resolved) : null, ctx.member.id, now]);
        await ctx.audit(q, { action: "pipeline.configure", object_type: "pipeline", object_id: id, summary: `Lưu cấu hình ${p.name} phiên bản ${newVersion}${resolved.length ? `, chuyển ${moved.length} cơ hội` : ""}`, reason: b.note, before, after: snapshot });
        await ctx.outbox(q, { aggregate_type: "pipeline", aggregate_id: id, aggregate_version: newVersion, type: "PipelineConfigChanged", payload: { pipeline_id: id, config_version: newVersion } });
        return { config_version: newVersion };
      });
      for (const o of moved) ctx.emit({ to: [o.owner_id], type: "opportunity.updated", data: { id: o.id } });
      return { status: 200, body: { data: { pipeline_id: id, config_version: result.config_version, moved: moved.length, migration_plan: resolved }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Lý do mất (cấu hình tập trung). */
  app.get("/api/v1/loss-reasons", async (req, reply) => {
    const ctx = req.ctx;
    const { include_inactive } = z.object({ include_inactive: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    return sendOk(reply, await lossReasons(ctx, include_inactive === "1"), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/loss-reasons", async (req, reply) =>
    withIdempotency(req, reply, "POST /loss-reasons", async () => {
      const ctx = req.ctx;
      ctx.require("pipeline.configure");
      const b = zReasonCreate.parse(req.body ?? {});
      if ((await ctx.q("SELECT 1 FROM loss_reasons WHERE code = $1", [b.code])).length) throw new DomainError("CONFLICT", "Mã lý do đã tồn tại", { fieldErrors: { code: "Đã tồn tại" } });
      const pos = Number((await ctx.q<{ m: number }>("SELECT COALESCE(max(position), 0)::int AS m FROM loss_reasons"))[0]?.m ?? 0) + 1;
      const rid = newId("lr");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO loss_reasons (id, tenant_id, code, label, requires_competitor, active, position) VALUES ($1,$2,$3,$4,$5,true,$6)", [rid, ctx.tenant.id, b.code, b.label, b.requires_competitor, pos]);
        await ctx.audit(q, { action: "loss_reason.create", object_type: "loss_reason", object_id: rid, summary: `Thêm lý do mất "${b.label}"`, after: b });
      });
      return { status: 201, body: { data: { id: rid, code: b.code }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/loss-reasons/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /loss-reasons/:id", async () => {
      const ctx = req.ctx;
      ctx.require("pipeline.configure");
      const { id } = req.params as { id: string };
      const b = zReasonPatch.parse(req.body ?? {});
      const cur = (await ctx.q<any>("SELECT * FROM loss_reasons WHERE id = $1", [id]))[0];
      if (!cur) throw new DomainError("NOT_FOUND");
      const next = { label: b.label ?? cur.label, requires_competitor: b.requires_competitor ?? cur.requires_competitor, active: b.active ?? cur.active, position: b.position ?? cur.position };
      await ctx.tx(async (q) => {
        await q.query("UPDATE loss_reasons SET label = $2, requires_competitor = $3, active = $4, position = $5 WHERE id = $1", [id, next.label, next.requires_competitor, next.active, next.position]);
        await ctx.audit(q, { action: "loss_reason.update", object_type: "loss_reason", object_id: id, summary: `Sửa lý do mất "${cur.label}"`, before: { label: cur.label, requires_competitor: cur.requires_competitor, active: cur.active, position: cur.position }, after: next });
      });
      return { status: 200, body: { data: { id, ...next }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Xoá lý do mất: đã dùng ở lần đóng nào thì chỉ ngừng dùng (giữ lịch sử), chưa dùng thì xoá. */
  app.delete("/api/v1/loss-reasons/:id", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /loss-reasons/:id", async () => {
      const ctx = req.ctx;
      ctx.require("pipeline.configure");
      const { id } = req.params as { id: string };
      const cur = (await ctx.q<any>("SELECT * FROM loss_reasons WHERE id = $1", [id]))[0];
      if (!cur) throw new DomainError("NOT_FOUND");
      const used = (await ctx.q("SELECT 1 FROM opportunity_closures WHERE reason_code = $1 LIMIT 1", [cur.code])).length > 0 || (await ctx.q("SELECT 1 FROM opportunities WHERE close_reason_code = $1 LIMIT 1", [cur.code])).length > 0;
      await ctx.tx(async (q) => {
        if (used) await q.query("UPDATE loss_reasons SET active = false WHERE id = $1", [id]);
        else await q.query("DELETE FROM loss_reasons WHERE id = $1", [id]);
        await ctx.audit(q, { action: used ? "loss_reason.deactivate" : "loss_reason.delete", object_type: "loss_reason", object_id: id, summary: `${used ? "Ngừng dùng" : "Xoá"} lý do mất "${cur.label}"`, before: { code: cur.code, label: cur.label, active: cur.active } });
      });
      return { status: 200, body: { data: { id, deleted: !used, deactivated: used }, meta: ctx.meta() } };
    }, { required: true })
  );
}

export type { StageRow };
