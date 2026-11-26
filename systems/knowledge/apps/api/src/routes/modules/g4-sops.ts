/**
 * G4 · SOP: thư viện (M18), thiết kế theo bước (M19), sơ đồ + chạy thử (M20), biểu mẫu (M21).
 * - Bản hiện hành/chờ duyệt BẤT BIẾN: chỉ sửa định nghĩa khi phiên bản tài liệu còn là nháp (expected_version, không ghi đè mù).
 * - Kiểm tra đồ thị bằng validateSopGraph (domain); chặn gửi duyệt khi lỗi (submit guard "sop", AC23) chỉ rõ bước/nhánh.
 * - SLA chỉ là tham chiếu policy có phiên bản (HỆ.tên-policy); schema KHÔNG nhận số phút viết cứng.
 * - Consumer ReleaseActivated: sop_definitions current/superseded theo con trỏ hiện hành; KHÔNG đụng lượt chạy đang mở (AC24).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, SOP_STATE } from "@taki/contracts";
import { dryRunSop, fold, newId, validateSopGraph, type SopDefinition } from "@taki/domain";
import { contentHash, versionHash } from "@taki/domain/server";
import { registerConsumer, writeAudit } from "@taki/runtime";
import type { ServerDeps } from "../../server";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { aclSnapshot, decide, invalidateAcl, requireDocument } from "../../lib/access";
import { registerSubmitGuard } from "../../lib/approvals";
import { nextCode, policyEpoch } from "../../lib/serving";
import { realtime } from "../../realtime";
import { CONDITION_LABEL, EVIDENCE_LABEL, INPUT_LABEL, OUTCOME_LABEL, ROLE_LABEL, TRIGGER_LABEL, describeIssues, labelOf, requireSop, slaLabel, sopMarkdown, sopStateNote, stepViews, validateView, visibleRuns, visibleSops, type VisibleSop } from "../../lib/g4-sop";

// ------------------------------------------------------------------ schema định nghĩa (không có trường số phút SLA)

const zStepId = z.string().trim().min(1).max(60).regex(/^[a-z][a-z0-9_]*$/, "Mã bước dạng chữ thường, số, gạch dưới (ổn định)");
const zPolicyRef = z.string().trim().max(120).regex(/^[A-Z][A-Z0-9_]*\.[\w.@-]+$/, "SLA phải là tham chiếu policy có phiên bản dạng HỆ.tên-policy, không ghi số phút");
const zBranch = z.strictObject({ condition: zStepId, next: zStepId, label: z.string().trim().max(60).optional() });
const zCheck = z.strictObject({ key: zStepId, label: z.string().trim().min(1).max(120), required: z.boolean() });
const zStep = z.strictObject({
  id: zStepId,
  title: z.string().trim().min(1).max(120),
  role: z.string().trim().max(60),
  next: zStepId.nullable().optional(),
  branches: z.array(zBranch).max(6).optional(),
  terminal: z.boolean().optional(),
  outcome: z.string().trim().max(60).optional(),
  wait_for: z.string().trim().max(60).optional(),
  max_attempts: z.number().int().min(1).max(10).optional(),
  on_limit: zStepId.optional(),
  evidence: z.array(zStepId).max(10).optional(),
  checklist: z.array(zCheck).max(15).optional(),
  output_schema: z.record(z.string().max(60), z.string().max(60)).optional(),
  sla_ref: zPolicyRef.nullable().optional(),
  external_action: z.string().trim().max(80).nullable().optional(),
  alert_on_overdue: z.string().trim().max(60).optional()
});
export const zDefinition = z.strictObject({
  id: z.string().max(60).optional(),
  trigger: z.string().trim().min(1).max(60).regex(/^[A-Za-z][\w.]*$/, "Trigger là tên sự kiện"),
  input_required: z.array(z.string().trim().max(60)).max(20).optional(),
  sla_policy_ref: zPolicyRef.nullable().optional(),
  start: zStepId.optional(),
  steps: z.array(zStep).max(40)
});

const BASIC_TEMPLATE: SopDefinition = {
  trigger: "Manual",
  input_required: ["tenant_id"],
  sla_policy_ref: null,
  start: "start",
  steps: [
    { id: "start", title: "01 · Tiếp nhận", role: "owner", next: "finish", evidence: [], checklist: [{ key: "received", label: "Đã tiếp nhận yêu cầu", required: true }] },
    { id: "finish", title: "02 · Hoàn tất", role: "owner", terminal: true, outcome: "completed", evidence: [] }
  ]
};

// ------------------------------------------------------------------ DTO

function listItem(v: VisibleSop, owners: Map<string, any>, openRuns: Map<string, number> | null) {
  const def = v.sop.definition;
  const roles = [...new Set(def.steps.map((s) => s.role))].map((k) => ({ key: k, label: labelOf(ROLE_LABEL, k) }));
  const outcomes = [...new Set(def.steps.filter((s) => s.terminal && s.outcome).map((s) => s.outcome!))].map((k) => ({ key: k, label: labelOf(OUTCOME_LABEL, k) }));
  const val = validateSopGraph(def);
  return {
    id: v.sop.id,
    code: v.sop.code,
    title: v.sop.title,
    purpose: v.sop.purpose,
    scope_label: v.sop.scope_label,
    version_label: v.sop.version_label,
    state: v.state,
    state_label: SOP_STATE[v.state]?.label ?? v.state,
    state_note: sopStateNote(v.sop.v_state),
    trigger: v.sop.trigger,
    trigger_label: labelOf(TRIGGER_LABEL, v.sop.trigger),
    roles,
    step_count: def.steps.length,
    outcomes,
    owner: lite(owners, v.sop.owner_member_id),
    document: { id: v.doc.id, code: v.doc.code, title: v.doc.title, classification: v.doc.classification, version_id: v.sop.version_id, version_state: v.sop.v_state },
    effective_from: iso(v.sop.v_effective_from),
    valid: val.valid,
    error_count: val.issues.filter((i) => i.severity === "error").length,
    open_runs: openRuns ? openRuns.get(v.sop.id) ?? 0 : null,
    is_demo: v.sop.is_demo,
    updated_at: iso(v.sop.updated_at)
  };
}

async function detailOf(ctx: any, v: VisibleSop) {
  const def = v.sop.definition;
  const owners = await membersLite(ctx, [v.sop.owner_member_id, v.sop.v_author]);
  const siblings = await visibleSops(ctx, "s.code = $1", [v.sop.code]);
  const runs = await visibleRuns(ctx, "r.sop_definition_id = $1", [v.sop.id]);
  const editable = v.state !== "draft" ? { ok: false, reason: `Bản ${v.sop.version_label} đang ở trạng thái "${SOP_STATE[v.state]?.label ?? v.state}": định nghĩa đã khoá theo hash; chỉ sửa trên bản nháp` } : !ctx.has("sop.design") ? { ok: false, reason: "Vai trò của bạn không có quyền thiết kế SOP" } : await requireDocument(ctx, v.doc.id, "edit").then(() => ({ ok: true, reason: null as string | null })).catch(() => ({ ok: false, reason: "Bạn không có quyền biên soạn tài liệu SOP này" }));
  const canRun = v.state !== "current" ? { ok: false, reason: "Chỉ bắt đầu lượt chạy trên bản hiện hành" } : !ctx.has("sop.run") ? { ok: false, reason: "Vai trò của bạn không có quyền chạy SOP" } : { ok: true, reason: null };
  const newer = siblings.filter((s) => s.sop.v_no > v.sop.v_no).map((s) => ({ id: s.sop.id, version_label: s.sop.version_label, state: s.state, state_label: SOP_STATE[s.state]?.label ?? s.state }));
  const ends = def.steps.filter((s) => s.terminal);
  return {
    sop: {
      id: v.sop.id,
      code: v.sop.code,
      title: v.sop.title,
      purpose: v.sop.purpose,
      scope_label: v.sop.scope_label,
      version_label: v.sop.version_label,
      state: v.state,
      state_label: SOP_STATE[v.state]?.label ?? v.state,
      state_note: sopStateNote(v.sop.v_state),
      trigger: def.trigger,
      trigger_label: labelOf(TRIGGER_LABEL, def.trigger),
      input_required: (def.input_required ?? []).map((k) => ({ key: k, label: labelOf(INPUT_LABEL, k) })),
      sla: slaLabel(def.sla_policy_ref ?? v.sop.sla_policy_ref),
      outputs: ends.map((s) => ({ step_id: s.id, outcome: s.outcome ?? null, label: labelOf(OUTCOME_LABEL, s.outcome ?? null) })),
      evidence_all: [...new Set(def.steps.flatMap((s) => s.evidence ?? []))].map((k) => ({ key: k, label: labelOf(EVIDENCE_LABEL, k) })),
      definition: def,
      definition_hash: v.sop.definition_hash,
      version: v.sop.version,
      owner: lite(owners, v.sop.owner_member_id),
      author: lite(owners, v.sop.v_author),
      document: { id: v.doc.id, code: v.doc.code, title: v.doc.title, classification: v.doc.classification, version_id: v.sop.version_id, version_label: v.sop.v_label, version_state: v.sop.v_state, effective_from: iso(v.sop.v_effective_from) },
      steps: stepViews(def),
      start: def.start ?? def.steps[0]?.id ?? null,
      validation: validateView(def),
      last_validation: v.sop.validation ?? null,
      is_demo: v.sop.is_demo,
      updated_at: iso(v.sop.updated_at)
    },
    versions: siblings.map((s) => ({ id: s.sop.id, version_label: s.sop.version_label, state: s.state, state_label: SOP_STATE[s.state]?.label ?? s.state, is_this: s.sop.id === v.sop.id })),
    newer_versions: newer,
    open_runs: runs.filter((r) => !["completed", "cancelled"].includes(r.run.state)).map((r) => ({ id: r.run.id, code: r.run.code, state: r.run.state, current_step_id: r.run.current_step_id, owner_member_id: r.run.owner_member_id })),
    editable,
    can_run: canRun,
    note: "Hoàn thành quy trình không tự đổi lead thành đủ điều kiện, không thắng cơ hội và không xác nhận thanh toán."
  };
}

// ------------------------------------------------------------------ submit guard + consumer

/** Lỗi SOP_GRAPH_INVALID chỉ rõ bước/nhánh (AC23); null nếu đồ thị hợp lệ. */
export function graphInvalidError(def: { id: string; code: string; version_label: string; definition: SopDefinition }): DomainError | null {
  const r = validateSopGraph(def.definition);
  if (r.valid) return null;
  const issues = describeIssues(def.definition, r.issues.filter((i) => i.severity === "error"));
  const first = issues[0];
  const where = first ? `${first.step_title ? `bước "${first.step_title}"` : "đồ thị"}${first.branch_label ? `, nhánh "${first.branch_label}"` : first.via[0]?.branch_label ? ` (đi tới từ nhánh "${first.via[0].branch_label}" của ${first.via[0].step_title})` : ""}` : "đồ thị";
  return new DomainError("SOP_GRAPH_INVALID", `${def.code}/${def.version_label} chưa hợp lệ: ${issues.length} lỗi, đầu tiên ở ${where}. Sửa trước khi gửi duyệt hoặc phát hành.`, { context: { sop_definition_id: def.id, issues } });
}

/** Chặn gửi duyệt phiên bản SOP có đồ thị lỗi (AC23). Phiên bản chưa gắn định nghĩa: bỏ qua (xem docs/notes/g4.md "Cần ghép"). */
export async function assertSopSubmittable(query: (sql: string, params?: unknown[]) => Promise<any[]>, versionId: string): Promise<void> {
  const def = (await query("SELECT id, code, version_label, definition FROM sop_definitions WHERE version_id = $1", [versionId]))[0] as { id: string; code: string; version_label: string; definition: SopDefinition } | undefined;
  if (!def) return;
  const err = graphInvalidError(def);
  if (err) throw err;
}

registerSubmitGuard("sop", async (ctx, args) => assertSopSubmittable((s, p) => ctx.q(s, p), args.version_id));

/** ReleaseActivated: bản mới hiện hành → định nghĩa current, bản cũ superseded. Lượt chạy đang mở KHÔNG đổi (ghim). Sự kiện muộn bị bỏ qua. */
registerConsumer({
  name: "g4.sop_release",
  types: ["ReleaseActivated"],
  async handle(q, e, now) {
    const versionId = String(e.payload?.version_id ?? "");
    const documentId = String(e.payload?.document_id ?? e.aggregate_id);
    if (!versionId) return;
    const v = (await q.query<{ content_state: string }>("SELECT content_state FROM document_versions WHERE id = $1", [versionId])).rows[0];
    if (!v || v.content_state !== "current") return; // đến muộn: bản này không còn hiện hành
    const cur = (await q.query<{ id: string }>("UPDATE sop_definitions SET state = 'current', updated_at = $2, version = version + 1 WHERE version_id = $1 AND state <> 'current' RETURNING id", [versionId, now])).rows;
    const old = (await q.query<{ id: string }>("UPDATE sop_definitions SET state = 'superseded', updated_at = $3, version = version + 1 WHERE document_id = $1 AND version_id <> $2 AND state = 'current' RETURNING id", [documentId, versionId, now])).rows;
    if (!cur.length && !old.length) return;
    await writeAudit(q, { tenant_id: e.tenant_id, actor_id: "system:release", actor_type: "system", action: "sop.state_synced", object_type: "sop_definition", object_id: cur[0]?.id ?? old[0]?.id ?? versionId, summary: `Đồng bộ trạng thái SOP theo phát hành: ${cur.length} hiện hành, ${old.length} đã thay thế; lượt chạy đang mở giữ phiên bản đã ghim`, trace_id: e.correlation_id, at: now });
    realtime.publish(e.tenant_id, realtime.onlineMembers(e.tenant_id), { type: "sop.updated", data: { document_id: documentId }, at: now });
  }
});

/** Gửi duyệt / thu hồi: đồng bộ trạng thái định nghĩa (nguồn chuẩn vẫn là trạng thái phiên bản tài liệu). */
registerConsumer({
  name: "g4.sop_lifecycle",
  types: ["DocumentSubmitted", "DocumentRevoked"],
  async handle(q, e, now) {
    if (e.type === "DocumentSubmitted") {
      const versionId = String(e.payload?.version_id ?? e.aggregate_id);
      await q.query("UPDATE sop_definitions SET state = 'in_review', updated_at = $2, version = version + 1 WHERE version_id = $1 AND state = 'draft'", [versionId, now]);
      return;
    }
    const documentId = String(e.payload?.document_id ?? e.aggregate_id);
    const versionId = (e.payload?.version_id as string | null) ?? null;
    const r = await q.query<{ id: string }>("UPDATE sop_definitions SET state = 'revoked', updated_at = $3, version = version + 1 WHERE document_id = $1 AND ($2::text IS NULL OR version_id = $2) AND state IN ('current','superseded','archived') RETURNING id", [documentId, versionId, now]);
    if (r.rows.length) await writeAudit(q, { tenant_id: e.tenant_id, actor_id: "system:revocation", actor_type: "system", action: "sop.revoked_synced", object_type: "sop_definition", object_id: r.rows[0].id, summary: `Tài liệu SOP bị thu hồi: ${r.rows.length} định nghĩa chuyển Thu hồi`, trace_id: e.correlation_id, at: now });
  }
});

// ------------------------------------------------------------------ route

export async function registerSopRoutes(app: FastifyInstance, _deps: ServerDeps) {
  /** M18: thư viện SOP theo quyền (bản nháp/chờ duyệt chỉ hiện cho người biên soạn/duyệt/chủ sở hữu). */
  app.get("/api/v1/sops", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("sop.read");
    const qy = z.object({ state: z.string().max(20).optional(), owner: z.string().max(80).optional(), scope: z.string().max(120).optional(), q: z.string().max(100).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    let rows = await visibleSops(ctx);
    const facets = {
      states: [...new Set(rows.map((r) => r.state))].map((s) => ({ key: s, label: SOP_STATE[s]?.label ?? s })),
      scopes: [...new Set(rows.map((r) => r.sop.scope_label))],
      owners: [...new Set(rows.map((r) => r.sop.owner_member_id).filter(Boolean) as string[])]
    };
    if (qy.state) rows = rows.filter((r) => r.state === qy.state);
    if (qy.owner) rows = rows.filter((r) => r.sop.owner_member_id === qy.owner);
    if (qy.scope) rows = rows.filter((r) => r.sop.scope_label === qy.scope);
    if (qy.q?.trim()) {
      const f = fold(qy.q);
      rows = rows.filter((r) => fold(`${r.sop.code} ${r.sop.title} ${r.doc.code}`).includes(f));
    }
    const owners = await membersLite(ctx, [...facets.owners, ...rows.map((r) => r.sop.owner_member_id)]);
    const runs = await visibleRuns(ctx);
    const open = new Map<string, number>();
    for (const r of runs) if (!["completed", "cancelled"].includes(r.run.state)) open.set(r.run.sop_definition_id, (open.get(r.run.sop_definition_id) ?? 0) + 1);
    const { items, page } = pageOf(rows.map((r) => listItem(r, owners, open)), qy.cursor, qy.limit, `sops:${ctx.member.id}:${qy.state ?? ""}:${qy.owner ?? ""}:${qy.scope ?? ""}:${qy.q ?? ""}`);
    return sendOk(reply, { items, facets: { ...facets, owners: facets.owners.map((id) => lite(owners, id)).filter(Boolean) }, can_create: ctx.has("sop.design") && ctx.has("doc.create") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page });
  });

  app.get("/api/v1/sops/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("sop.read");
    const { id } = req.params as { id: string };
    const v = await requireSop(ctx, id);
    const d = await detailOf(ctx, v);
    const warnings: string[] = [];
    if (v.state === "superseded") warnings.push(`Bản ${v.sop.version_label} không còn hiện hành; chỉ dùng để đối chiếu và cho các lượt chạy đã ghim`);
    if (v.state === "revoked") warnings.push("SOP đã bị thu hồi; không bắt đầu lượt chạy mới");
    return sendOk(reply, d, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: v.sop.version, warnings }));
  });

  /** Tạo SOP từ mẫu: tài liệu type sop + v1 nháp + định nghĩa nháp (không phát hành, không tự cấp quyền rộng). */
  app.post("/api/v1/sops", async (req, reply) =>
    withIdempotency(req, reply, "POST /sops", async () => {
      const ctx = req.ctx;
      ctx.require("sop.design", "doc.create");
      const body = z.strictObject({
        template: z.enum(["basic", "copy"]),
        from_sop_id: z.string().max(80).optional(),
        code: z.string().trim().toUpperCase().regex(/^SOP-[A-Z0-9-]{2,30}$/, "Mã SOP dạng SOP-XXX"),
        title: z.string().trim().min(3).max(160),
        purpose: z.string().trim().min(5).max(500),
        scope_label: z.string().trim().min(2).max(120),
        space_id: z.string().max(80),
        classification: z.enum(["public", "internal", "restricted"]).optional()
      }).parse(req.body ?? {});
      if ((await ctx.q("SELECT 1 FROM sop_definitions WHERE code = $1", [body.code])).length) throw new DomainError("CONFLICT", `Mã ${body.code} đã tồn tại; tạo phiên bản mới qua đề xuất cải tiến hoặc biên soạn`, { fieldErrors: { code: "Mã đã tồn tại" } });
      const space = (await ctx.q<{ id: string; org_unit_id: string | null; default_classification: string; owner_member_id: string | null; name: string }>("SELECT id, org_unit_id, default_classification, owner_member_id, name FROM spaces WHERE id = $1", [body.space_id]))[0];
      if (!space) throw new DomainError("NOT_FOUND", "Không có không gian này", { fieldErrors: { space_id: "Không tồn tại" } });
      const classification = (body.classification ?? space.default_classification) as "public" | "internal" | "restricted";
      const snap = await aclSnapshot(ctx);
      if (space.owner_member_id !== ctx.member.id && !decide(snap, ctx.principal, { id: "__new__", space_id: space.id, classification }, "read").allowed) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền trong không gian này", { fieldErrors: { space_id: "Ngoài phạm vi" } });
      let def: SopDefinition = JSON.parse(JSON.stringify(BASIC_TEMPLATE));
      let fromCode: string | null = null;
      if (body.template === "copy") {
        if (!body.from_sop_id) throw new DomainError("VALIDATION_FAILED", "Chọn SOP mẫu để sao chép", { fieldErrors: { from_sop_id: "Bắt buộc" } });
        const src = await requireSop(ctx, body.from_sop_id);
        def = JSON.parse(JSON.stringify(src.sop.definition));
        fromCode = `${src.sop.code}/${src.sop.version_label}`;
      }
      def.id = body.code;
      const content = sopMarkdown(body.title, body.purpose, body.scope_label, def);
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const docCode = await nextCode(q, ctx.tenant.id, "KB");
        const docId = newId("doc");
        const verId = newId("ver");
        const sopId = newId("sop");
        await q.query(
          `INSERT INTO documents (id, tenant_id, code, title, type, space_id, owner_member_id, org_unit_id, applies_to, classification, language, labels, origin, review_cycle_days, lifecycle, search_text, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,'sop',$5,$6,$7,$8,$9,'vi',$10,$11,90,'active',$12,$13,$14,$14,1)`,
          [docId, ctx.tenant.id, docCode, body.title, space.id, ctx.member.id, space.org_unit_id ?? ctx.member.org_unit_id, body.scope_label, classification, ["sop"], fromCode ? `Tạo từ mẫu ${fromCode}` : "Tạo từ mẫu SOP cơ bản", fold(`${docCode} ${body.title} ${body.code} sop`), ctx.member.id, at]
        );
        await q.query(
          `INSERT INTO document_versions (id, tenant_id, document_id, version_no, label, revision, content, content_hash, content_state, processing_state, index_state, author_member_id, change_reason, material_change, created_at, updated_at)
           VALUES ($1,$2,$3,1,'v1',1,$4,$5,'draft','ready','none',$6,$7,true,$8,$8)`,
          [verId, ctx.tenant.id, docId, content, versionHash(content), ctx.member.id, fromCode ? `Tạo từ mẫu ${fromCode}` : "Tạo từ mẫu SOP cơ bản", at]
        );
        // Quyền tối thiểu cho người tạo trên CHÍNH tài liệu nháp của mình (biên soạn + gửi duyệt); không mở rộng ra người khác
        const epoch = await policyEpoch(q);
        for (const action of ["edit", "submit"]) {
          const gid = newId("acl");
          await q.query("INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, action, effect, reason, granted_by, granted_at, policy_epoch) VALUES ($1,$2,'member',$3,'document',$4,$5,'allow',$6,$3,$7,$8)", [gid, ctx.tenant.id, ctx.member.id, docId, action, "Người tạo SOP từ mẫu biên soạn bản nháp của mình", at, epoch]);
          await q.query("INSERT INTO acl_grant_events (id, tenant_id, grant_id, event, actor_id, reason, epoch, occurred_at) VALUES ($1,$2,$3,'granted',$4,$5,$6,$7)", [newId("age"), ctx.tenant.id, gid, ctx.member.id, "Tạo SOP từ mẫu", epoch, at]);
        }
        const val = validateSopGraph(def);
        await q.query(
          `INSERT INTO sop_definitions (id, tenant_id, code, version_label, document_id, version_id, title, purpose, scope_label, owner_member_id, trigger, definition, definition_hash, validation, sla_policy_ref, state, is_demo, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,'v1',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'draft',$15,$9,$16,$16,1)`,
          [sopId, ctx.tenant.id, body.code, docId, verId, body.title, body.purpose, body.scope_label, ctx.member.id, def.trigger, JSON.stringify(def), contentHash(def), JSON.stringify({ ...val, checked_at: at }), def.sla_policy_ref ?? null, ctx.isDemoTenant, at]
        );
        await ctx.audit(q, { action: "sop.created", object_type: "sop_definition", object_id: sopId, summary: `Tạo ${body.code}/v1 (nháp) từ ${fromCode ?? "mẫu cơ bản"} · tài liệu ${docCode}`, after: { document_id: docId, version_id: verId, state: "draft" } });
        await ctx.outbox(q, { aggregate_type: "sop_definition", aggregate_id: sopId, type: "SopDraftCreated", payload: { sop_definition_id: sopId, document_id: docId, version_id: verId } });
        return { id: sopId, document_id: docId, document_code: docCode, version_id: verId };
      });
      invalidateAcl(ctx);
      ctx.emit({ to: "tenant", type: "sop.updated", data: { id: out.id } });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** M19: lưu định nghĩa CHỈ trên bản nháp (expected_version; bản hiện hành bất biến). */
  app.put("/api/v1/sops/:id/definition", async (req, reply) =>
    withIdempotency(req, reply, "PUT /sops/:id/definition", async () => {
      const ctx = req.ctx;
      ctx.require("sop.design");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(0), definition: zDefinition, title: z.string().trim().min(3).max(160).optional(), purpose: z.string().trim().min(5).max(500).optional(), scope_label: z.string().trim().min(2).max(120).optional() }).parse(req.body ?? {});
      const v = await requireSop(ctx, id);
      if (v.state !== "draft") throw new DomainError("CONFLICT", `Bản ${v.sop.code}/${v.sop.version_label} đang "${SOP_STATE[v.state]?.label ?? v.state}": định nghĩa đã khoá; chỉ sửa trên bản nháp mới`, { context: { state: v.state } });
      await requireDocument(ctx, v.doc.id, "edit");
      assertVersion(v.sop.version, body.expected_version, "Định nghĩa SOP");
      const def = { ...body.definition, id: v.sop.code } as SopDefinition;
      const val = validateSopGraph(def);
      const hash = contentHash(def);
      const at = ctx.nowIso();
      const r = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>("UPDATE sop_definitions SET definition = $2, definition_hash = $3, trigger = $4, sla_policy_ref = $5, validation = $6, title = COALESCE($7, title), purpose = COALESCE($8, purpose), scope_label = COALESCE($9, scope_label), updated_at = $10, version = version + 1 WHERE id = $1 AND version = $11 AND state = 'draft' RETURNING version", [v.sop.id, JSON.stringify(def), hash, def.trigger, def.sla_policy_ref ?? null, JSON.stringify({ ...val, checked_at: at }), body.title ?? null, body.purpose ?? null, body.scope_label ?? null, at, body.expected_version]);
        if (!u.rows.length) {
          const cur = (await q.query<{ version: number }>("SELECT version FROM sop_definitions WHERE id = $1", [v.sop.id])).rows[0];
          throw new DomainError("VERSION_CONFLICT", "Định nghĩa SOP đã thay đổi sau khi bạn mở; tải bản mới trước khi lưu", { currentVersion: cur?.version, context: { current_version: cur?.version } });
        }
        await ctx.audit(q, { action: "sop.definition_saved", object_type: "sop_definition", object_id: v.sop.id, summary: `Lưu nháp định nghĩa ${v.sop.code}/${v.sop.version_label} (${def.steps.length} bước, ${val.valid ? "hợp lệ" : "còn lỗi"})`, before: { hash: v.sop.definition_hash }, after: { hash, valid: val.valid } });
        await ctx.outbox(q, { aggregate_type: "sop_definition", aggregate_id: v.sop.id, aggregate_version: u.rows[0].version, type: "SopDefinitionSaved", payload: { sop_definition_id: v.sop.id, definition_hash: hash } });
        return u.rows[0].version;
      });
      ctx.emit({ to: "tenant", type: "sop.updated", data: { id: v.sop.id } });
      const fresh = await requireSop(ctx, v.sop.id);
      return { status: 200, body: { data: { ...(await detailOf(ctx, fresh)), saved_version: r }, meta: ctx.meta({ version: r }) } };
    }, { required: true })
  );

  /**
   * "Kiểm tra quy trình": kiểm đồ thị đã lưu (hoặc bản đang soạn gửi kèm, không lưu). for_submit=true → lỗi trả 422 SOP_GRAPH_INVALID
   * (như khi gửi duyệt). Kết quả của bản nháp đã lưu được ghi lại thời điểm kiểm tra.
   */
  app.post("/api/v1/sops/:id/validate", async (req, reply) =>
    withIdempotency(req, reply, "POST /sops/:id/validate", async () => {
      const ctx = req.ctx;
      ctx.require("sop.read");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ definition: zDefinition.optional(), for_submit: z.boolean().optional() }).parse(req.body ?? {});
      const v = await requireSop(ctx, id);
      const def = (body.definition ?? v.sop.definition) as SopDefinition;
      const view = validateView(def);
      const at = ctx.nowIso();
      if (!body.definition && v.state === "draft") {
        await ctx.tx(async (q) => {
          await q.query("UPDATE sop_definitions SET validation = $2 WHERE id = $1", [v.sop.id, JSON.stringify({ valid: view.valid, issues: view.issues, checked_at: at })]);
          await ctx.audit(q, { action: "sop.validated", object_type: "sop_definition", object_id: v.sop.id, summary: `Kiểm tra ${v.sop.code}/${v.sop.version_label}: ${view.valid ? "hợp lệ" : `${view.error_count} lỗi`}` });
        });
      }
      if (body.for_submit) {
        const err = graphInvalidError({ id: v.sop.id, code: v.sop.code, version_label: v.sop.version_label, definition: def });
        if (err) throw err;
      }
      return { status: 200, body: { data: { ...view, checked_at: at, saved: !body.definition, sop_definition_id: v.sop.id, state: v.state }, meta: ctx.meta({ as_of: at }) } };
    }, { required: true })
  );

  /** M20 "Chạy thử quy trình": dryRunSop với điều kiện người dùng chọn. Không tạo lượt chạy, không ghi gì. */
  app.post("/api/v1/sops/:id/dry-run", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("sop.read");
    const { id } = req.params as { id: string };
    const body = z.strictObject({ conditions: z.record(z.string().max(60), z.union([z.boolean(), z.array(z.boolean()).max(10)])).default({}) }).parse(req.body ?? {});
    const v = await requireSop(ctx, id);
    const def = v.sop.definition;
    const val = validateSopGraph(def);
    const r = dryRunSop(def, body.conditions);
    const steps = stepViews(def);
    const path = r.path.map((sid, i) => {
      const s = steps.find((x) => x.id === sid)!;
      const nxt = r.path[i + 1] ?? null;
      const via = nxt ? s.branches.find((b) => b.next === nxt)?.label ?? (s.on_limit === nxt ? `Quá ${s.max_attempts} lần` : null) : null;
      return { index: i + 1, step_id: sid, title: s.title, role_label: s.role_label, terminal: s.terminal, outcome_label: s.outcome_label, branch_to_next: via };
    });
    return sendOk(reply, {
      valid: val.valid,
      conditions: body.conditions,
      condition_labels: Object.fromEntries(Object.keys(body.conditions).map((k) => [k, labelOf(CONDITION_LABEL, k)])),
      path,
      outcome: r.outcome,
      outcome_label: r.outcome ? labelOf(OUTCOME_LABEL, r.outcome) : null,
      ended_at: r.ended_at,
      truncated: r.truncated,
      note: "Chạy thử chỉ mô phỏng đường đi theo điều kiện chọn; không tạo lượt chạy, không gửi khách, không đổi lead thành đủ điều kiện hoặc thắng cơ hội."
    }, ctx.meta({ as_of: ctx.nowIso(), warnings: val.valid ? [] : ["Định nghĩa còn lỗi đồ thị; kết quả chạy thử có thể dừng giữa chừng"] }));
  });
}
