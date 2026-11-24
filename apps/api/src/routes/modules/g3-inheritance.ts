/**
 * G3 · M17 DNA phòng ban và thương hiệu: kế thừa Công ty → thương hiệu/đơn vị → phòng ban → mục đích agent (đặc tả mục 6).
 * - GET /dna/inheritance: giá trị hiệu lực từng tầng + tầng gốc kế thừa + phần bổ sung + ngoại lệ; bảng tóm tắt như ảnh M17.
 * - GET /dna/inheritance/compare?base=&target=: "So sánh phần ghi đè" giữa hai tầng.
 * - POST /dna/overrides: trường cho phép bổ sung/ghi đè → áp dụng; trường khoá/luật cấm → KHÔNG áp dụng, lưu đề xuất ngoại lệ
 *   (proposed_exception) và trả 422 OVERRIDE_FORBIDDEN kèm mã đề xuất (AC21). Phản hồi được lưu theo Idempotency-Key nên thử lại
 *   không tạo đề xuất trùng.
 * - POST /dna/overrides/:id/decide: chỉ người có dna.manage (chủ sở hữu DNA) + xác thực lại. Duyệt ngoại lệ KHÔNG tự mở quyền tài liệu.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zExpectedVersion, zId, zReason, type Tone } from "@taki/contracts";
import { fold, newId } from "@taki/domain";
import type { ServerDeps } from "../../server";
import { problem, sendOk, iso } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite, type MemberLite } from "../../lib/common";
import { notify } from "../../lib/notify";
import {
  DIFFERENCE_LABEL, LEVEL_LABEL, OVERRIDE_STATUS, UNCONFIRMED, canSeeStatement, cellKey, compareCells, computeInheritance, isLockedField, layerOrder, loadRefs, loadStatements, ruleOf, statusOf,
  type Cell, type DnaRefs, type FieldRow, type InhStatement, type OverrideRow
} from "../../lib/g3-dna";
import { permissionsForRoles } from "@taki/contracts";
import type { Ctx } from "../../context";

const OVERRIDE_COLUMNS = "id, layer_id, field_key, mode, value, status, blocked_reason, proposal_reason, decision_reason, proposed_by, decided_by, decided_at, created_at, version";

async function loadOverrides(ctx: Ctx, where = "TRUE", params: unknown[] = []): Promise<OverrideRow[]> {
  const rows = await ctx.q<OverrideRow & { decided_at: any; created_at: any }>(`SELECT ${OVERRIDE_COLUMNS} FROM dna_overrides WHERE ${where} ORDER BY created_at, id`, params);
  return rows.map((r) => ({ ...r, decided_at: r.decided_at ? iso(r.decided_at) : null, created_at: iso(r.created_at)!, version: Number(r.version) }));
}

/** Thành viên có quyền quyết định ngoại lệ DNA (dna.manage). */
async function dnaManagers(ctx: Ctx): Promise<string[]> {
  const rows = await ctx.q<{ member_id: string; roles: string[] }>("SELECT ms.member_id, ms.roles FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE ms.status = 'active' AND m.status = 'active'");
  return rows.filter((r) => permissionsForRoles(r.roles ?? []).has("dna.manage")).map((r) => r.member_id).sort();
}

export interface InheritanceData {
  refs: DnaRefs;
  order: ReturnType<typeof layerOrder>;
  fields: FieldRow[];
  cells: Map<string, Cell>;
  overrides: OverrideRow[];
  statements: InhStatement[];
}

export async function loadInheritance(ctx: Ctx): Promise<InheritanceData> {
  const refs = await loadRefs(ctx);
  const statements = (await loadStatements(ctx, "s.field_key IS NOT NULL")).filter((s) => canSeeStatement(ctx, s)).map((s) => ({ id: s.id, code: s.code, field_key: s.field_key, layer_id: s.layer_id, claim: s.claim, status: s.status, scope_label: s.scope_label, owner_member_id: s.owner_member_id }));
  const overrides = await loadOverrides(ctx);
  const layers = [...refs.layers.values()];
  const fields = [...refs.fields.values()];
  return { refs, order: layerOrder(layers), fields, cells: computeInheritance(layers, fields, statements, overrides), overrides, statements };
}

function overrideView(o: OverrideRow, d: InheritanceData, mem: Map<string, MemberLite>, orgName: Map<string, string>) {
  const l = d.refs.layers.get(o.layer_id);
  const f = d.refs.fields.get(o.field_key);
  return {
    id: o.id,
    layer: l ? { id: l.id, name: l.name, level: l.level, level_label: LEVEL_LABEL[l.level] ?? l.level, org_name: l.org_unit_id ? orgName.get(l.org_unit_id) ?? null : null } : null,
    field: f ? { key: f.key, label: f.label, rule: ruleOf(f) } : { key: o.field_key, label: o.field_key, rule: { key: "unknown", label: "Không rõ", tone: "neutral" as Tone } },
    mode: o.mode,
    mode_label: o.mode === "append" ? "Bổ sung" : "Ghi đè",
    value: o.value,
    status: { key: o.status, ...(OVERRIDE_STATUS[o.status] ?? { label: o.status, tone: "neutral" as Tone }) },
    blocked_reason: o.blocked_reason,
    proposal_reason: o.proposal_reason,
    decision_reason: o.decision_reason,
    proposed_by: lite(mem, o.proposed_by),
    decided_by: lite(mem, o.decided_by),
    decided_at: o.decided_at,
    created_at: o.created_at,
    version: o.version
  };
}

function cellView(c: Cell, d: InheritanceData) {
  const origin = c.origin_layer_id ? d.refs.layers.get(c.origin_layer_id) : undefined;
  return {
    ...c,
    value_label: c.value ?? (c.value_state === "conflict" ? "Mâu thuẫn chờ chủ sở hữu xử lý" : UNCONFIRMED),
    origin_layer_name: origin?.name ?? null,
    origin_label: c.inherited ? `Kế thừa từ ${origin?.name ?? "tầng trên"}` : origin ? "Đặt tại tầng này" : UNCONFIRMED
  };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/dna/inheritance", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dna.read");
    const d = await loadInheritance(ctx);
    const orgs = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM org_units");
    const orgName = new Map(orgs.map((o) => [o.id, o.name]));
    const agents = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM agents");
    const agentName = new Map(agents.map((a) => [a.id, a.name]));
    const stOwners = new Map(d.statements.map((s) => [s.id, s.owner_member_id]));
    const mem = await membersLite(ctx, [...d.overrides.flatMap((o) => [o.proposed_by, o.decided_by]), ...d.statements.map((s) => s.owner_member_id), ...[...d.refs.pillars.values()].map((p) => p.owner_member_id)]);
    const layers = d.order.map((l) => ({ id: l.id, level: l.level, level_label: LEVEL_LABEL[l.level] ?? l.level, name: l.name, depth: l.depth, parent_layer_id: l.parent_layer_id, org_unit: l.org_unit_id ? { id: l.org_unit_id, name: orgName.get(l.org_unit_id) ?? l.org_unit_id } : null, agent: l.agent_id ? { id: l.agent_id, name: agentName.get(l.agent_id) ?? l.agent_id } : null }));
    const fields = d.fields.map((f) => ({ key: f.key, pillar: f.pillar, pillar_name: d.refs.pillars.get(f.pillar)?.name ?? f.pillar, label: f.label, description: f.description, override_mode: f.override_mode, is_prohibition: f.is_prohibition, rule: ruleOf(f) }));
    const cells = [...d.cells.values()].map((c) => cellView(c, d));
    // Bảng tóm tắt M17: giá trị gốc ở tầng công ty theo trường, phần bổ sung/ghi đè ở tầng dưới, ngoại lệ đề xuất
    const root = d.order[0];
    const entries: Record<string, unknown>[] = [];
    if (root) {
      for (const f of d.fields) {
        const c = d.cells.get(cellKey(root.id, f.key))!;
        const ownerId = c.statements[0] ? stOwners.get(c.statements[0].id) ?? null : d.refs.pillars.get(f.pillar)?.owner_member_id ?? null;
        entries.push({ id: `base:${f.key}`, kind: "base", layer_id: root.id, layer_name: root.name, field_key: f.key, title: f.label, detail: cellView(c, d).value_label, rule: ruleOf(f), status: c.value_state === "confirmed" ? statusOf("verified") : c.value_state === "conflict" ? statusOf("conflict") : statusOf("unconfirmed"), owner: lite(mem, ownerId), statement_ids: c.statements.map((s) => s.id) });
      }
    }
    for (const o of d.overrides) {
      const l = d.refs.layers.get(o.layer_id);
      const f = d.refs.fields.get(o.field_key);
      if (!l || !f) continue;
      const active = o.status === "active";
      const st = { key: o.status, ...(OVERRIDE_STATUS[o.status] ?? { label: o.status, tone: "neutral" as Tone }) };
      entries.push({ id: `ovr:${o.id}`, kind: active ? (o.mode === "append" ? "append" : "override") : "exception", layer_id: l.id, layer_name: active ? l.name : `Ngoại lệ đề xuất · ${l.name}`, field_key: f.key, title: active ? f.label : o.value, detail: active ? o.value : `${f.label}${o.blocked_reason ? ` · ${o.blocked_reason}` : ""}`, rule: active ? ruleOf(f) : st, status: st, owner: lite(mem, o.proposed_by), override_id: o.id });
    }
    const overrides = d.overrides.map((o) => overrideView(o, d, mem, orgName));
    return sendOk(reply, {
      layers,
      fields,
      cells,
      entries,
      overrides,
      pending_exceptions: d.overrides.filter((o) => o.status === "proposed_exception").length,
      can: { propose: ctx.has("dna.contribute") || ctx.has("dna.manage"), decide: ctx.has("dna.manage") },
      rule: "Phòng ban chỉ bổ sung hoặc ghi đè trường được cho phép; quy tắc cấm ở cấp công ty không bị ghi đè"
    }, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  app.get("/api/v1/dna/inheritance/compare", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dna.read");
    const { base, target } = z.object({ base: zId, target: zId }).parse(req.query ?? {});
    const d = await loadInheritance(ctx);
    const b = d.refs.layers.get(base);
    const t = d.refs.layers.get(target);
    if (!b || !t) throw new DomainError("NOT_FOUND", "Không có tầng DNA này");
    const rows = d.fields.map((f) => {
      const cb = d.cells.get(cellKey(b.id, f.key))!;
      const ct = d.cells.get(cellKey(t.id, f.key))!;
      const cmp = compareCells(f, cb, ct);
      return { field_key: f.key, label: f.label, rule: ruleOf(f), base: cellView(cb, d), target: cellView(ct, d), difference: { key: cmp.difference, ...DIFFERENCE_LABEL[cmp.difference] }, added: cmp.added, note: cmp.note };
    });
    return sendOk(reply, { base: { id: b.id, name: b.name, level_label: LEVEL_LABEL[b.level] }, target: { id: t.id, name: t.name, level_label: LEVEL_LABEL[t.level] }, rows, changed: rows.filter((r) => !["same", "locked", "unconfirmed"].includes(r.difference.key)).length }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/dna/overrides", async (req, reply) =>
    withIdempotency(req, reply, "POST /dna/overrides", async () => {
      const ctx = req.ctx;
      ctx.requireAny("dna.contribute", "dna.manage");
      const body = z.strictObject({ layer_id: zId, field_key: z.string().trim().min(2).max(60), mode: z.enum(["append", "override"]), value: z.string().trim().min(3, "Nội dung tối thiểu 3 ký tự").max(1000), reason: zReason }).parse(req.body ?? {});
      const refs = await loadRefs(ctx);
      const layer = refs.layers.get(body.layer_id);
      if (!layer) throw new DomainError("VALIDATION_FAILED", "Không có tầng DNA này", { fieldErrors: { layer_id: "Không tồn tại" } });
      if (!layer.parent_layer_id) throw new DomainError("VALIDATION_FAILED", "Tầng công ty đặt bằng tuyên bố DNA đã xác nhận, không dùng ghi đè", { fieldErrors: { layer_id: "Chọn tầng thương hiệu, phòng ban hoặc agent" } });
      if (!ctx.has("dna.manage")) {
        if (layer.level === "brand") throw new DomainError("SCOPE_DENIED", "Tầng thương hiệu chỉ chủ sở hữu DNA đề xuất");
        if (!layer.org_unit_id || layer.org_unit_id !== ctx.member.org_unit_id) throw new DomainError("SCOPE_DENIED", "Bạn chỉ đề xuất cho tầng thuộc đơn vị của mình");
      }
      const field = refs.fields.get(body.field_key);
      if (!field) throw new DomainError("VALIDATION_FAILED", "Trường DNA không có trong schema kế thừa", { fieldErrors: { field_key: "Không tồn tại" } });
      if (isLockedField(field)) {
        // AC21: không áp dụng; lưu đề xuất ngoại lệ cho người có thẩm quyền rồi trả OVERRIDE_FORBIDDEN kèm mã đề xuất
        const existing = (await loadOverrides(ctx, "layer_id = $1 AND field_key = $2 AND status = 'proposed_exception'", [layer.id, field.key])).find((o) => fold(o.value) === fold(body.value));
        let proposalId = existing?.id ?? null;
        if (!proposalId) {
          const managers = await dnaManagers(ctx);
          const id = newId("ovr");
          const reason = field.is_prohibition ? "Luật cấm ở cấp công ty: tầng dưới không được nới lỏng; đã lưu thành đề xuất ngoại lệ chờ chủ sở hữu DNA" : "Trường bị khoá ở cấp công ty: tầng dưới không được ghi đè; đã lưu thành đề xuất ngoại lệ chờ chủ sở hữu DNA";
          await ctx.tx(async (q) => {
            await q.query("INSERT INTO dna_overrides (id, tenant_id, layer_id, field_key, mode, value, status, blocked_reason, proposal_reason, proposed_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,'proposed_exception',$7,$8,$9,$10,1)", [id, ctx.tenant.id, layer.id, field.key, body.mode, body.value, reason, body.reason, ctx.member.id, ctx.nowIso()]);
            await ctx.audit(q, { action: "dna.override_blocked", object_type: "dna_override", object_id: id, summary: `Chặn ghi đè trường khoá "${field.label}" ở tầng ${layer.name}; lưu đề xuất ngoại lệ`, reason: body.reason, after: { status: "proposed_exception", field: field.key, layer: layer.id }, outcome: "denied" });
            await ctx.outbox(q, { aggregate_type: "dna_override", aggregate_id: id, aggregate_version: 1, type: "DnaExceptionProposed", payload: { id, version: 1 } });
            await notify(q, { tenant_id: ctx.tenant.id, member_ids: managers, category: "approval", kind: "dna.exception_proposed", title: `Đề xuất ngoại lệ DNA chờ quyết định: ${field.label}`, link: `/dna/inheritance?exception=${id}`, object_type: "dna_override", object_id: id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
          });
          proposalId = id;
        }
        const detail = `Trường "${field.label}" là ${field.is_prohibition ? "luật cấm" : "trường khoá"} ở cấp công ty nên không ghi đè được. Đã lưu đề xuất ngoại lệ chờ người có thẩm quyền quyết định.`;
        return { status: 422, body: problem("OVERRIDE_FORBIDDEN", ctx.traceId, detail, undefined, { proposal_id: proposalId, proposal_status: "proposed_exception", proposal_status_label: OVERRIDE_STATUS.proposed_exception.label, field_key: field.key, layer_id: layer.id, existing: Boolean(existing) }, undefined, ctx.requestId) };
      }
      if (field.override_mode === "append" && body.mode === "override") throw new DomainError("OVERRIDE_FORBIDDEN", `Trường "${field.label}" chỉ cho phép bổ sung, không cho ghi đè`, { context: { field_key: field.key, allowed_mode: "append" } });
      if (body.mode === "override") {
        const active = await loadOverrides(ctx, "layer_id = $1 AND field_key = $2 AND status = 'active' AND mode = 'override'", [layer.id, field.key]);
        if (active.length) throw new DomainError("CONFLICT", "Tầng này đã có ghi đè đang áp dụng cho trường; đề nghị cập nhật thay vì tạo bản thứ hai");
      }
      const id = newId("ovr");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO dna_overrides (id, tenant_id, layer_id, field_key, mode, value, status, blocked_reason, proposal_reason, proposed_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,'active',NULL,$7,$8,$9,1)", [id, ctx.tenant.id, layer.id, field.key, body.mode, body.value, body.reason, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "dna.override_applied", object_type: "dna_override", object_id: id, summary: `${body.mode === "append" ? "Bổ sung" : "Ghi đè"} trường "${field.label}" ở tầng ${layer.name}`, reason: body.reason, after: { status: "active", mode: body.mode } });
        await ctx.outbox(q, { aggregate_type: "dna_override", aggregate_id: id, aggregate_version: 1, type: "DnaOverrideApplied", payload: { id, version: 1 } });
      });
      ctx.emit({ to: "tenant", type: "dna.updated", data: { id } });
      const d = await loadInheritance(ctx);
      const mem = await membersLite(ctx, [ctx.member.id]);
      const o = d.overrides.find((x) => x.id === id)!;
      const orgName = new Map<string, string>();
      return { status: 201, body: { data: { override: overrideView(o, d, mem, orgName), effective: cellView(d.cells.get(cellKey(layer.id, field.key))!, d) }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/dna/overrides/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /dna/overrides/:id/decide", async () => {
      const ctx = req.ctx;
      ctx.require("dna.manage");
      const body = z.strictObject({ decision: z.enum(["approve", "reject"]), reason: zReason, expected_version: zExpectedVersion }).parse(req.body ?? {});
      const { id } = req.params as { id: string };
      const o = (await loadOverrides(ctx, "id = $1", [id]))[0];
      if (!o) throw new DomainError("NOT_FOUND");
      if (o.status !== "proposed_exception") throw new DomainError("ALREADY_DECIDED", "Đề xuất này không còn chờ quyết định");
      assertVersion(o.version, body.expected_version, "Đề xuất ngoại lệ");
      ctx.requireStepUp();
      const refs = await loadRefs(ctx);
      const f = refs.fields.get(o.field_key);
      const l = refs.layers.get(o.layer_id);
      const status = body.decision === "approve" ? "approved_exception" : "rejected";
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE dna_overrides SET status = $3, decided_by = $4, decided_at = $5, decision_reason = $6, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'proposed_exception' RETURNING id", [o.id, body.expected_version, status, ctx.member.id, ctx.nowIso(), body.reason]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Đề xuất vừa được cập nhật", { currentVersion: o.version + 1 });
        await ctx.audit(q, { action: `dna.exception_${body.decision}`, object_type: "dna_override", object_id: o.id, summary: `${body.decision === "approve" ? "Duyệt" : "Từ chối"} ngoại lệ "${f?.label ?? o.field_key}" ở tầng ${l?.name ?? o.layer_id}`, reason: body.reason, before: { status: o.status }, after: { status } });
        await ctx.outbox(q, { aggregate_type: "dna_override", aggregate_id: o.id, aggregate_version: o.version + 1, type: "DnaExceptionDecided", payload: { id: o.id, version: o.version + 1, decision: body.decision } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [o.proposed_by], category: "approval", kind: "dna.exception_decided", title: `Đề xuất ngoại lệ DNA: ${OVERRIDE_STATUS[status].label}`, link: `/dna/inheritance?exception=${o.id}`, object_type: "dna_override", object_id: o.id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
      });
      ctx.emit({ to: "tenant", type: "dna.updated", data: { id: o.id } });
      const d = await loadInheritance(ctx);
      const mem = await membersLite(ctx, [o.proposed_by, ctx.member.id]);
      const after = d.overrides.find((x) => x.id === o.id)!;
      const warnings = status === "approved_exception" ? ["Ngoại lệ đã duyệt không tự mở quyền tài liệu; cấp quyền thực hiện riêng qua quản trị quyền"] : [];
      return { status: 200, body: { data: { override: overrideView(after, d, mem, new Map()) }, meta: ctx.meta({ warnings }) } };
    }, { required: true })
  );
}
