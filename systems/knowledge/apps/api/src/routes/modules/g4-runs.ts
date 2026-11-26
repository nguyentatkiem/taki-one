/**
 * G4 · Lượt chạy SOP (M22, M36), ngoại lệ và cải tiến (M23).
 * - Lượt chạy GHIM định nghĩa + hash + policy_version lúc bắt đầu; phát hành bản mới không đổi lượt chạy đang mở (AC24).
 *   Chuyển phiên bản = đề xuất (run_migrations) + duyệt (approval handler "run_migration") + audit riêng.
 * - Lưu nháp checklist ≠ hoàn thành bước. Hoàn thành kiểm bằng chứng (missingEvidence): thiếu → EVIDENCE_INSUFFICIENT nêu thiếu gì (AC26);
 *   dữ liệu cũ (expected_revision lệch) → VERSION_CONFLICT. Hoàn tất KHÔNG đổi lead/cơ hội/thanh toán.
 * - Việc Workspace qua lib/connectors (mô phỏng, chưa kết nối thật): external_ref = RUN:step:attempt lưu TRƯỚC khi gọi;
 *   timeout → unknown; lần sau TRA CỨU theo external_ref trước khi tạo lại → một việc cho mỗi run/step (AC25).
 * - Ngoại lệ ràng buộc run + step + hạn + người duyệt; duyệt KHÔNG sửa SOP chung hay lượt chạy khác (AC27).
 * - Webhook: crm LeadAssigned → tạo lượt chạy (idempotent theo lead + phiên bản phân công); workspace TaskAccepted/Completed → cập nhật việc.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, EXCEPTION_STATUS, EXTERNAL_STATE, IMPROVEMENT_STATUS, RUN_STATE, SOP_STATE, STEP_EXEC_STATE, zReason } from "@taki/contracts";
import { missingChecklist, missingEvidence, newId, nextStepAfter, type SopDefinition } from "@taki/domain";
import { contentHash, versionHash } from "@taki/domain/server";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import { iso, pageOf, sendOk } from "../../http";
import { idemKey, withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { canDocument, memberPrincipal, requireDocument } from "../../lib/access";
import { createApproval, decideApproval, registerApprovalHandler } from "../../lib/approvals";
import { callExternal, lookupExternal } from "../../lib/connectors";
import { notify } from "../../lib/notify";
import { nextCode } from "../../lib/serving";
import { registerWebhookProcessor } from "../../lib/webhook";
import { realtime } from "../../realtime";
import {
  EVIDENCE_LABEL, EXTERNAL_RANK, OUTCOME_LABEL, RUN_COLUMNS, SE_COLUMNS, SOP_SELECT, assertRunTransition, canActOnStep, checkEvidenceValue, createRun, evidenceSource, insertStepExecution, labelOf, memberCanReadQ,
  requireRun, requireSop, rolePerms, routeInto, runStateForStep, stepOf, stepViews, visibleRuns, visibleSops, type RunCtx, type RunRow, type SopRow, type StepExecRow
} from "../../lib/g4-sop";

const TZ = "Asia/Ho_Chi_Minh";
const NO_BUSINESS_EFFECT = "Hoàn tất bước chỉ ghi nhận quy trình; không đổi lead thành đủ điều kiện, không thắng cơ hội, không xác nhận thanh toán, không gửi khách.";
const zKey = z.string().trim().min(1).max(60).regex(/^[a-z][a-z0-9_]*$/);

const OPEN = ["created", "running", "waiting"];

function evLabel(k: string) {
  return { key: k, label: labelOf(EVIDENCE_LABEL, k) };
}

async function currentExec(ctx: Ctx, rc: RunCtx, stepId: string): Promise<{ se: StepExecRow; stepDef: NonNullable<ReturnType<typeof stepOf>> }> {
  if (!OPEN.includes(rc.run.state)) throw new DomainError("CONFLICT", `${rc.run.code} đã ${RUN_STATE[rc.run.state]?.label.toLowerCase() ?? rc.run.state}; không thao tác thêm trên bước`, { context: { state: rc.run.state } });
  if (rc.run.current_step_id !== stepId) throw new DomainError("CONFLICT", `Bước "${stepId}" không phải bước hiện tại của ${rc.run.code}; tải lại lượt chạy`, { context: { current_step_id: rc.run.current_step_id } });
  const se = (await ctx.q<StepExecRow>(`SELECT ${SE_COLUMNS} FROM step_executions WHERE run_id = $1 AND step_id = $2 AND state IN ('active','waiting') ORDER BY attempt DESC LIMIT 1`, [rc.run.id, stepId]))[0];
  const stepDef = stepOf(rc.run.pinned_definition, stepId);
  if (!se || !stepDef) throw new DomainError("CONFLICT", "Bước hiện tại chưa có bản ghi thực hiện; tải lại lượt chạy");
  return { se, stepDef };
}

function migrationHash(run: Pick<RunRow, "id" | "revision" | "pinned_definition_hash">, toHash: string, mapping: Record<string, string | null>, risk: string): string {
  return contentHash({ run_id: run.id, run_revision: run.revision, from: run.pinned_definition_hash, to: toHash, mapping, risk });
}

// ------------------------------------------------------------------ chi tiết lượt chạy

async function runDetail(ctx: Ctx, rc: RunCtx) {
  const def = rc.run.pinned_definition;
  const steps = stepViews(def);
  const execs = await ctx.q<StepExecRow>(`SELECT ${SE_COLUMNS} FROM step_executions WHERE run_id = $1 ORDER BY started_at NULLS LAST, attempt`, [rc.run.id]);
  const evid = await ctx.q<{ id: string; step_id: string; evidence_key: string; ref: string; source_system: string; is_simulated: boolean; added_by: string; added_at: Date }>("SELECT id, step_id, evidence_key, ref, source_system, is_simulated, added_by, added_at FROM step_evidence WHERE run_id = $1 ORDER BY added_at, id", [rc.run.id]);
  const migs = await ctx.q<{ id: string; code: string; from_definition_id: string; to_definition_id: string; completed_steps: string[]; step_mapping: Record<string, string | null>; risk: string; reason: string; status: string; approval_id: string | null; proposed_by: string; created_at: Date }>("SELECT id, code, from_definition_id, to_definition_id, completed_steps, step_mapping, risk, reason, status, approval_id, proposed_by, created_at FROM run_migrations WHERE run_id = $1 ORDER BY created_at DESC", [rc.run.id]);
  const aprs = migs.length ? await ctx.q<{ id: string; code: string; content_hash: string; state: string; reviewers: string[]; decided_by: string | null; decided_at: Date | null; decision_reason: string | null }>("SELECT id, code, content_hash, state, reviewers, decided_by, decided_at, decision_reason FROM approvals WHERE id = ANY($1)", [migs.map((m) => m.approval_id).filter(Boolean)]) : [];
  const exs = await ctx.q<{ id: string; code: string; step_id: string; title: string; status: string; valid_until: Date | null; approver_member_id: string | null }>("SELECT id, code, step_id, title, status, valid_until, approver_member_id FROM sop_exceptions WHERE run_id = $1 ORDER BY created_at", [rc.run.id]);
  const integ = (await ctx.q<{ status: string; sandbox_enabled: boolean; last_success_at: Date | null }>("SELECT status, sandbox_enabled, last_success_at FROM integrations WHERE kind = 'workspace'"))[0] ?? null;
  const siblings = await visibleSops(ctx, "s.code = $1", [rc.sop.code]);
  const defsById = new Map(siblings.map((s) => [s.sop.id, s]));
  const members = await membersLite(ctx, [rc.run.owner_member_id, rc.sop.owner_member_id, ...execs.flatMap((e) => [e.owner_member_id, e.completed_by]), ...evid.map((e) => e.added_by), ...migs.map((m) => m.proposed_by), ...aprs.flatMap((a) => [...a.reviewers, a.decided_by]), ...exs.map((x) => x.approver_member_id)]);
  const current = execs.filter((e) => e.step_id === rc.run.current_step_id && ["active", "waiting"].includes(e.state)).sort((a, b) => b.attempt - a.attempt)[0] ?? null;
  const curStep = stepOf(def, rc.run.current_step_id);
  const missE = curStep && current ? missingEvidence(curStep, current.evidence) : [];
  const missC = curStep && current ? missingChecklist(curStep, current.checklist) : [];
  const open = OPEN.includes(rc.run.state);
  const canAct = canActOnStep(ctx, rc, current);
  const pinnedVNo = rc.sop.v_no;
  const newer = siblings.filter((s) => s.sop.v_no > pinnedVNo).map((s) => ({ id: s.sop.id, version_label: s.sop.version_label, state: s.state, state_label: SOP_STATE[s.state]?.label ?? s.state, title: s.sop.title }));
  const pendingMig = migs.find((m) => m.status === "pending");
  const newerCurrent = newer.find((n) => n.state === "current") ?? null;
  const completeReason = !open ? "Lượt chạy đã kết thúc" : !ctx.has("sop.run") ? "Vai trò của bạn không có quyền chạy SOP" : !canAct ? "Chỉ người phụ trách bước, người phụ trách lượt chạy hoặc chủ quy trình được hoàn tất" : current && ["unknown", "pending"].includes(current.external_state) ? "Việc Workspace đang ở trạng thái chưa rõ: tra cứu trước" : missE.length ? `Còn thiếu bằng chứng: ${missE.map((k) => labelOf(EVIDENCE_LABEL, k)).join(", ")}` : missC.length ? `Còn mục checklist bắt buộc: ${missC.map((k) => curStep?.checklist?.find((c) => c.key === k)?.label ?? k).join(", ")}` : null;
  const execView = (e: StepExecRow) => {
    const sv = steps.find((s) => s.id === e.step_id);
    return {
      id: e.id, step_id: e.step_id, step_title: sv?.title ?? e.step_id, attempt: e.attempt, role_label: sv?.role_label ?? e.role_ref, owner: lite(members, e.owner_member_id), state: e.state, state_label: STEP_EXEC_STATE[e.state]?.label ?? e.state,
      checklist: (sv?.checklist ?? []).map((c) => ({ ...c, checked: Boolean(e.checklist?.[c.key]) })), checklist_saved_at: iso(e.checklist_saved_at),
      evidence: (sv?.evidence ?? []).map((x) => ({ ...x, value: e.evidence?.[x.key] ?? null, source_system: evidenceSource(x.key) })),
      branch_taken: e.branch_taken, branch_label: e.branch_taken ? sv?.branches.find((b) => b.condition === e.branch_taken)?.label ?? e.branch_taken : null, result: e.result,
      external_ref: e.external_ref, external_state: e.external_state, external_state_label: EXTERNAL_STATE[e.external_state]?.label ?? e.external_state, external_id: e.external_id,
      revision: e.revision, started_at: iso(e.started_at), completed_at: iso(e.completed_at), completed_by: lite(members, e.completed_by)
    };
  };
  return {
    run: { id: rc.run.id, code: rc.run.code, state: rc.run.state, state_label: RUN_STATE[rc.run.state]?.label ?? rc.run.state, trigger_ref: rc.run.trigger_ref, outcome: rc.run.outcome, outcome_label: rc.run.outcome ? labelOf(OUTCOME_LABEL, rc.run.outcome) : null, owner: lite(members, rc.run.owner_member_id), inputs: rc.run.inputs, attempts: rc.run.attempts, started_by: rc.run.started_by, started_at: iso(rc.run.started_at), completed_at: iso(rc.run.completed_at), cancel_reason: rc.run.cancel_reason, revision: rc.run.revision, is_demo: rc.run.is_demo, policy_version: rc.run.policy_version },
    pinned: { sop_definition_id: rc.sop.id, code: rc.sop.code, version_label: rc.sop.version_label, title: rc.sop.title, definition_hash: rc.run.pinned_definition_hash, sop_state: defsById.get(rc.sop.id)?.state ?? rc.sop.state, document: { id: rc.doc.id, code: rc.doc.code, title: rc.doc.title, version_id: rc.sop.version_id } },
    steps,
    executions: execs.map(execView),
    current: current && curStep ? { ...execView(current), step: steps.find((s) => s.id === curStep.id)!, missing_evidence: missE.map(evLabel), missing_checklist: missC.map((k) => ({ key: k, label: curStep.checklist?.find((c) => c.key === k)?.label ?? k })) } : null,
    evidence_records: evid.map((e) => ({ id: e.id, step_id: e.step_id, key: e.evidence_key, label: labelOf(EVIDENCE_LABEL, e.evidence_key), ref: e.ref, source_system: e.source_system, is_simulated: e.is_simulated, verified: false, verify_note: e.source_system === "app06" ? "Nhập trong ứng dụng" : `Chưa xác minh với ${e.source_system === "crm" ? "CRM" : e.source_system === "workspace" ? "Workspace" : "hệ nguồn"} (chưa kết nối)`, added_by: lite(members, e.added_by), added_at: iso(e.added_at) })),
    workspace: { status: integ?.status ?? "not_connected", sandbox: Boolean(integ?.sandbox_enabled), label: integ?.status === "connected" ? "Đã kết nối" : integ?.sandbox_enabled ? "Chưa đồng bộ thật · mô phỏng" : "Chưa kết nối", last_success_at: iso(integ?.last_success_at) },
    newer_versions: newer,
    migrations: migs.map((m) => {
      const a = aprs.find((x) => x.id === m.approval_id);
      return { id: m.id, code: m.code, from: { id: m.from_definition_id, version_label: defsById.get(m.from_definition_id)?.sop.version_label ?? null }, to: { id: m.to_definition_id, version_label: defsById.get(m.to_definition_id)?.sop.version_label ?? null }, completed_steps: m.completed_steps, step_mapping: m.step_mapping, risk: m.risk, reason: m.reason, status: m.status, proposed_by: lite(members, m.proposed_by), created_at: iso(m.created_at), approval: a ? { id: a.id, code: a.code, content_hash: a.content_hash, state: a.state, reviewers: a.reviewers.map((r) => lite(members, r)), decided_by: lite(members, a.decided_by), decided_at: iso(a.decided_at), decision_reason: a.decision_reason, can_decide: a.state === "pending" && a.reviewers.includes(ctx.member.id) && ctx.has("approval.decide") && m.proposed_by !== ctx.member.id } : null };
    }),
    exceptions: exs.map((x) => ({ id: x.id, code: x.code, step_id: x.step_id, step_title: stepOf(def, x.step_id)?.title ?? x.step_id, title: x.title, status: x.status, status_label: EXCEPTION_STATUS[x.status]?.label ?? x.status, valid_until: iso(x.valid_until), approver: lite(members, x.approver_member_id) })),
    can: {
      complete: { ok: !completeReason, reason: completeReason },
      workspace_task: { ok: open && canAct && ctx.has("sop.run") && Boolean(current), reason: !open ? "Lượt chạy đã kết thúc" : !canAct ? "Chỉ người phụ trách bước hoặc chủ quy trình mở việc" : !current ? "Không có bước đang làm" : null },
      propose_migration: { ok: open && Boolean(newerCurrent) && !pendingMig && (ctx.has("sop.run") || ctx.has("sop.design")), reason: !open ? "Lượt chạy đã kết thúc" : pendingMig ? `Đã có đề xuất ${pendingMig.code} đang chờ duyệt` : !newerCurrent ? (newer.length ? `Bản ${newer[0].version_label} chưa hiện hành; lượt chạy giữ ${rc.sop.version_label}` : "Chưa có bản hiện hành mới hơn") : null, target: newerCurrent },
      cancel: { ok: open && canAct, reason: !open ? "Lượt chạy đã kết thúc" : !canAct ? "Chỉ người phụ trách lượt chạy hoặc chủ quy trình được huỷ" : null }
    },
    note: NO_BUSINESS_EFFECT
  };
}

// ------------------------------------------------------------------ duyệt chuyển phiên bản (AC24)

registerApprovalHandler("run_migration", {
  label: "Chuyển phiên bản lượt chạy",
  async current(q, a) {
    const m = (await q.query<{ run_id: string; to_definition_id: string; step_mapping: Record<string, string | null>; risk: string; status: string }>("SELECT run_id, to_definition_id, step_mapping, risk, status FROM run_migrations WHERE id = $1", [a.object_id])).rows[0];
    if (!m || m.status !== "pending") return null;
    const run = (await q.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM process_runs r WHERE r.id = $1`, [m.run_id])).rows[0];
    const to = (await q.query<{ definition_hash: string }>("SELECT definition_hash FROM sop_definitions WHERE id = $1", [m.to_definition_id])).rows[0];
    if (!run || !to) return null;
    return { hash: migrationHash(run, to.definition_hash, m.step_mapping, m.risk), revision: run.revision };
  },
  async authorize(ctx, a) {
    const m = (await ctx.q<{ run_id: string }>("SELECT run_id FROM run_migrations WHERE id = $1", [a.object_id]))[0];
    if (!m) throw new DomainError("NOT_FOUND");
    await requireRun(ctx, m.run_id);
  },
  async onApproved(q, ctx, a) {
    const m = (await q.query<{ id: string; code: string; run_id: string; to_definition_id: string; step_mapping: Record<string, string | null> }>("SELECT id, code, run_id, to_definition_id, step_mapping FROM run_migrations WHERE id = $1 FOR UPDATE", [a.object_id])).rows[0];
    const run = (await q.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM process_runs r WHERE r.id = $1 FOR UPDATE`, [m.run_id])).rows[0];
    const to = (await q.query<SopRow>(`${SOP_SELECT} WHERE s.id = $1`, [m.to_definition_id])).rows[0];
    if (!OPEN.includes(run.state)) throw new DomainError("CONFLICT", "Lượt chạy đã kết thúc; không chuyển phiên bản");
    const toDef = to.definition;
    const attempts = { ...run.attempts };
    const cur = run.current_step_id;
    const mapped = cur ? m.step_mapping[cur] ?? null : null;
    let newCur = cur;
    let state = run.state;
    if (cur && mapped && mapped !== cur) {
      await q.query("UPDATE step_executions SET state = 'cancelled', result = $2, revision = revision + 1 WHERE run_id = $1 AND step_id = $3 AND state IN ('active','waiting')", [run.id, `Chuyển phiên bản theo ${m.code}`, cur]);
      const routed = routeInto(toDef, mapped, attempts);
      state = runStateForStep(routed.step);
      await insertStepExecution(q, { tenantId: ctx.tenant.id, run, step: routed.step, attempt: routed.attempt, sopOwner: to.owner_member_id, at: ctx.nowIso(), state: state === "waiting" ? "waiting" : "active" });
      newCur = routed.step.id;
    }
    assertRunTransition(run.state, state);
    const r = await q.query<{ revision: number }>("UPDATE process_runs SET sop_definition_id = $2, pinned_definition = $3, pinned_definition_hash = $4, current_step_id = $5, state = $6, attempts = $7, revision = revision + 1 WHERE id = $1 RETURNING revision", [run.id, to.id, JSON.stringify(toDef), to.definition_hash, newCur, state, JSON.stringify(attempts)]);
    await q.query("UPDATE run_migrations SET status = 'applied' WHERE id = $1", [m.id]);
    // Audit RIÊNG cho việc áp dụng chuyển phiên bản (ngoài audit của quyết định duyệt)
    await ctx.audit(q, { action: "run.migration_applied", object_type: "process_run", object_id: run.id, summary: `${run.code} chuyển từ định nghĩa ${run.sop_definition_id} sang ${to.code}/${to.version_label} theo ${m.code}`, reason: a.decision_reason ?? null, before: { sop_definition_id: run.sop_definition_id, pinned_definition_hash: run.pinned_definition_hash, current_step_id: cur }, after: { sop_definition_id: to.id, pinned_definition_hash: to.definition_hash, current_step_id: newCur } });
    await ctx.outbox(q, { aggregate_type: "process_run", aggregate_id: run.id, aggregate_version: r.rows[0].revision, type: "RunMigrated", payload: { run_id: run.id, migration_id: m.id, from_definition_id: run.sop_definition_id, to_definition_id: to.id } });
  },
  async onRejected(q, ctx, a, decision) {
    const m = (await q.query<{ id: string; run_id: string; code: string }>("UPDATE run_migrations SET status = 'rejected' WHERE id = $1 RETURNING id, run_id, code", [a.object_id])).rows[0];
    if (m) await ctx.audit(q, { action: "run.migration_rejected", object_type: "process_run", object_id: m.run_id, summary: `${m.code} ${decision === "reject" ? "bị từ chối" : "cần sửa"}: lượt chạy giữ phiên bản đã ghim`, reason: a.decision_reason ?? null });
  },
  link: (a) => `/approvals?open=${a.id}`
});

// ------------------------------------------------------------------ webhook CRM / Workspace (mô phỏng, chữ ký kiểm ở lib/webhook)

registerWebhookProcessor("crm", async (q, ev, deps) => {
  if (ev.event_type !== "LeadAssigned") return "ignored_type";
  const at = deps.clock.nowIso();
  const d = (ev.payload?.data ?? {}) as Record<string, unknown>;
  const leadId = typeof d.lead_id === "string" ? d.lead_id.trim().slice(0, 80) : "";
  const ownerId = typeof d.owner_id === "string" ? d.owner_id.trim().slice(0, 80) : "";
  const assignmentVersion = Math.max(1, Math.trunc(Number(d.assignment_version ?? 1)) || 1);
  if (!leadId || !ownerId) return "ignored_missing_fields";
  const frozen = (await q.query("SELECT id FROM automation_freezes WHERE active AND scope_type = 'tenant' LIMIT 1")).rows[0];
  if (frozen) return "blocked_automation_frozen";
  // Sự kiện cũ đến muộn: đã có lượt chạy cho phiên bản phân công mới hơn → bỏ qua (không quay lại người phụ trách cũ)
  const newer = (await q.query<{ code: string }>("SELECT code FROM process_runs WHERE trigger_ref = $1 AND COALESCE((inputs->>'assignment_version')::int, 0) > $2 LIMIT 1", [leadId, assignmentVersion])).rows[0];
  if (newer) return `ignored_stale:${newer.code}`;
  const sop = (await q.query<SopRow>(`${SOP_SELECT} WHERE s.trigger = 'LeadAssigned' AND v.content_state = 'current' ORDER BY s.code LIMIT 1`)).rows[0];
  if (!sop) return "ignored_no_current_sop";
  const can = await memberCanReadQ(q, ownerId, sop.document_id, at);
  const receiving = typeof d.receiving_owner_id === "string" ? d.receiving_owner_id.slice(0, 80) : null;
  const inputs: Record<string, unknown> = { lead_id: leadId, owner_id: ownerId, assignment_version: assignmentVersion, is_simulated: true, ...(receiving ? { receiving_owner_id: receiving } : {}) };
  const out = await createRun(q, { tenantId: ev.tenant_id, tz: TZ, sop, triggerRef: leadId, idempotencyKey: `crm:LeadAssigned:${leadId}:${assignmentVersion}`, ownerId: can.ok ? ownerId : null, inputs, startedBy: "system:crm", actorName: "CRM (mô phỏng)", at, correlationId: `trc_${ev.id}`, note: can.ok ? null : `Người được phân công không khả dụng (${can.reason}); chờ trưởng nhóm xử lý, không tự chuyển lead theo tên gần giống` });
  if (!out.created) return `duplicate_source:${out.run.code}`;
  const to = [can.ok ? ownerId : sop.owner_member_id].filter(Boolean) as string[];
  await notify(q, { tenant_id: ev.tenant_id, member_ids: to, category: "sop", kind: "run.started", title: can.ok ? `${out.run.code}: lead mới cần nhận theo ${sop.code}` : `${out.run.code}: người được phân công không khả dụng, cần trưởng nhóm xử lý`, link: `/runs/${out.run.id}`, object_type: "process_run", object_id: out.run.id, at, actor_member_id: null });
  realtime.publish(ev.tenant_id, to, { type: "run.updated", data: { id: out.run.id }, at });
  return `applied:${out.run.code}`;
});

registerWebhookProcessor("workspace", async (q, ev, deps) => {
  if (!["TaskAccepted", "TaskCompleted"].includes(ev.event_type)) return "ignored_type";
  const at = deps.clock.nowIso();
  const d = (ev.payload?.data ?? {}) as Record<string, unknown>;
  const ref = typeof d.external_ref === "string" ? d.external_ref.slice(0, 120) : "";
  if (!ref) return "ignored_missing_ref";
  const se = (await q.query<StepExecRow>(`SELECT ${SE_COLUMNS} FROM step_executions WHERE external_ref = $1 FOR UPDATE`, [ref])).rows[0];
  if (!se) return "ignored_unknown_ref";
  const target = ev.event_type === "TaskAccepted" ? "accepted" : "completed";
  if ((EXTERNAL_RANK[se.external_state] ?? 0) >= EXTERNAL_RANK[target]) return `ignored_stale:${se.external_state}`;
  const run = (await q.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM process_runs r WHERE r.id = $1 FOR UPDATE`, [se.run_id])).rows[0];
  const step = stepOf(run.pinned_definition, se.step_id);
  const taskId = typeof d.task_id === "string" ? d.task_id.slice(0, 80) : se.external_id ?? "";
  const evidence = { ...(se.evidence ?? {}) };
  const added: [string, string][] = [];
  if (step && ["active", "waiting"].includes(se.state)) {
    if (target === "accepted" && step.evidence?.includes("ack_ref") && !evidence.ack_ref) added.push(["ack_ref", typeof d.ack_ref === "string" ? d.ack_ref.slice(0, 80) : taskId]);
    if (target === "completed" && step.evidence?.includes("workspace_task_ref") && !evidence.workspace_task_ref) added.push(["workspace_task_ref", taskId]);
  }
  for (const [k, v] of added) evidence[k] = v;
  await q.query("UPDATE step_executions SET external_state = $2, external_id = COALESCE(external_id, $3), evidence = $4, revision = revision + 1 WHERE id = $1", [se.id, target, taskId || null, JSON.stringify(evidence)]);
  for (const [k, v] of added) await q.query("INSERT INTO step_evidence (id, tenant_id, run_id, step_id, evidence_key, ref, source_system, is_simulated, added_by, added_at) VALUES ($1,$2,$3,$4,$5,$6,'workspace',true,'system:workspace',$7)", [newId("sev"), ev.tenant_id, se.run_id, se.step_id, k, v, at]);
  let revision = run.revision;
  if (run.state === "waiting" && run.current_step_id === se.step_id && added.length) {
    assertRunTransition(run.state, "running");
    revision = (await q.query<{ revision: number }>("UPDATE process_runs SET state = 'running', revision = revision + 1 WHERE id = $1 RETURNING revision", [run.id])).rows[0].revision;
  }
  await writeAudit(q, { tenant_id: ev.tenant_id, actor_id: "system:workspace", actor_type: "system", action: `run.workspace_${target}`, object_type: "process_run", object_id: run.id, summary: `Workspace (mô phỏng) báo ${ev.event_type} cho ${ref}${added.length ? `; ghi bằng chứng ${added.map(([k]) => labelOf(EVIDENCE_LABEL, k)).join(", ")}` : ""}`, trace_id: `trc_${ev.id}`, at });
  if (revision !== run.revision) await writeOutbox(q, { tenant_id: ev.tenant_id, aggregate_type: "process_run", aggregate_id: run.id, aggregate_version: revision, type: "ProcessRunResumed", payload: { run_id: run.id, step_id: se.step_id }, correlation_id: `trc_${ev.id}`, at });
  realtime.publish(ev.tenant_id, [run.owner_member_id, se.owner_member_id].filter(Boolean) as string[], { type: "run.updated", data: { id: run.id }, at });
  return `applied:${target}`;
});

// ------------------------------------------------------------------ route

export async function registerRunRoutes(app: FastifyInstance, _deps: ServerDeps) {
  /** Bắt đầu lượt chạy thủ công trên bản HIỆN HÀNH; retry cùng Idempotency-Key trả cùng lượt chạy. */
  app.post("/api/v1/sop-runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /sop-runs", async () => {
      const ctx = req.ctx;
      ctx.require("sop.run");
      const body = z.strictObject({ sop_definition_id: z.string().max(80), trigger_ref: z.string().trim().min(2).max(80), owner_member_id: z.string().max(80).optional(), receiving_owner_id: z.string().max(80).optional(), inputs: z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean()])).optional() }).parse(req.body ?? {});
      const v = await requireSop(ctx, body.sop_definition_id);
      if (v.state !== "current") throw new DomainError("CONFLICT", `Chỉ bắt đầu lượt chạy trên bản hiện hành; ${v.sop.code}/${v.sop.version_label} đang "${SOP_STATE[v.state]?.label ?? v.state}"`, { context: { state: v.state } });
      const owner = body.owner_member_id ?? ctx.member.id;
      for (const [field, mid] of [["owner_member_id", owner], ["receiving_owner_id", body.receiving_owner_id]] as const) {
        if (!mid || mid === ctx.member.id) continue;
        const p = await memberPrincipal(ctx, mid).catch(() => null);
        if (!p || !(await canDocument(ctx, v.doc, "read", [p]))) throw new DomainError("VALIDATION_FAILED", "Người được giao không có quyền đọc SOP này; cần cấp quyền qua quản trị trước (hệ thống không tự cấp quyền)", { fieldErrors: { [field]: "Không có quyền đọc SOP" } });
      }
      const dup = (await visibleRuns(ctx, "r.trigger_ref = $1 AND r.state IN ('created','running','waiting')", [body.trigger_ref])).find((r) => r.sop.code === v.sop.code);
      if (dup) throw new DomainError("CONFLICT", `Đã có lượt chạy ${dup.run.code} đang mở cho ${body.trigger_ref}`, { context: { run_id: dup.run.id, run_code: dup.run.code } });
      const key = idemKey(req) ?? newId("k");
      const inputs = { ...(body.inputs ?? {}), owner_id: owner, ...(body.receiving_owner_id ? { receiving_owner_id: body.receiving_owner_id } : {}), is_simulated: ctx.isDemoTenant };
      const out = await ctx.tx((q) => createRun(q, { tenantId: ctx.tenant.id, tz: ctx.setting("business_timezone", ctx.tenant.timezone), sop: v.sop, triggerRef: body.trigger_ref, idempotencyKey: `manual:${ctx.member.id}:${key}`, ownerId: owner, inputs, startedBy: ctx.member.id, actorName: ctx.member.full_name, at: ctx.nowIso(), correlationId: ctx.traceId }));
      ctx.emit({ to: [...new Set([owner, ctx.member.id])], type: "run.updated", data: { id: out.run.id } });
      return { status: out.created ? 201 : 200, body: { data: { id: out.run.id, code: out.run.code, state: out.run.state, current_step_id: out.run.current_step_id, sop_definition_id: out.run.sop_definition_id, pinned_definition_hash: out.run.pinned_definition_hash, created: out.created }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/runs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("sop.read");
    const qy = z.object({ state: z.string().max(20).optional(), sop: z.string().max(80).optional(), mine: z.enum(["0", "1"]).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    let rows = await visibleRuns(ctx);
    if (qy.state) rows = rows.filter((r) => r.run.state === qy.state);
    if (qy.sop) rows = rows.filter((r) => r.sop.code === qy.sop || r.sop.id === qy.sop);
    const cur = rows.length ? await ctx.q<{ run_id: string; step_id: string; external_state: string; external_id: string | null; owner_member_id: string | null }>("SELECT run_id, step_id, external_state, external_id, owner_member_id FROM step_executions WHERE run_id = ANY($1) AND state IN ('active','waiting')", [rows.map((r) => r.run.id)]) : [];
    if (qy.mine === "1") rows = rows.filter((r) => r.run.owner_member_id === ctx.member.id || cur.some((c) => c.run_id === r.run.id && c.owner_member_id === ctx.member.id));
    const members = await membersLite(ctx, [...rows.map((r) => r.run.owner_member_id), ...cur.map((c) => c.owner_member_id)]);
    const items = rows.map((r) => {
      const c = cur.find((x) => x.run_id === r.run.id);
      const st = stepOf(r.run.pinned_definition, r.run.current_step_id);
      return { id: r.run.id, code: r.run.code, state: r.run.state, state_label: RUN_STATE[r.run.state]?.label ?? r.run.state, sop: { id: r.sop.id, code: r.sop.code, version_label: r.sop.version_label, title: r.sop.title }, current_step: st ? { id: st.id, title: st.title ?? st.id, owner: lite(members, c?.owner_member_id) } : null, owner: lite(members, r.run.owner_member_id), trigger_ref: r.run.trigger_ref, outcome: r.run.outcome, outcome_label: r.run.outcome ? labelOf(OUTCOME_LABEL, r.run.outcome) : null, workspace: c ? { external_state: c.external_state, label: EXTERNAL_STATE[c.external_state]?.label ?? c.external_state, external_id: c.external_id } : null, started_at: iso(r.run.started_at), is_demo: r.run.is_demo };
    });
    const { items: pageItems, page } = pageOf(items, qy.cursor, qy.limit, `runs:${ctx.member.id}:${qy.state ?? ""}:${qy.sop ?? ""}:${qy.mine ?? ""}`);
    return sendOk(reply, { items: pageItems }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page });
  });

  app.get("/api/v1/runs/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("sop.read");
    const { id } = req.params as { id: string };
    const rc = await requireRun(ctx, id);
    const d = await runDetail(ctx, rc);
    const warnings: string[] = [];
    if (d.newer_versions.length) warnings.push(`${rc.run.code} giữ ${rc.sop.code}/${rc.sop.version_label}; bản mới hơn không tự áp cho lượt chạy đang mở`);
    return sendOk(reply, d, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: rc.run.revision, warnings }));
  });

  /** Lưu NHÁP checklist (không hoàn thành bước). */
  app.put("/api/v1/runs/:id/steps/:step/checklist", async (req, reply) =>
    withIdempotency(req, reply, "PUT /runs/:id/steps/:step/checklist", async () => {
      const ctx = req.ctx;
      ctx.require("sop.run");
      const { id, step } = req.params as { id: string; step: string };
      const body = z.strictObject({ expected_revision: z.number().int().min(1), checklist: z.record(zKey, z.boolean()) }).parse(req.body ?? {});
      const rc = await requireRun(ctx, id);
      const { se, stepDef } = await currentExec(ctx, rc, step);
      if (!canActOnStep(ctx, rc, se)) throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách bước, người phụ trách lượt chạy hoặc chủ quy trình được cập nhật checklist");
      const keys = new Set((stepDef.checklist ?? []).map((c) => c.key));
      const bad = Object.keys(body.checklist).filter((k) => !keys.has(k));
      if (bad.length) throw new DomainError("VALIDATION_FAILED", "Mục checklist không thuộc bước này", { fieldErrors: Object.fromEntries(bad.map((k) => [`checklist.${k}`, "Không có trong biểu mẫu"])) });
      const merged = { ...(se.checklist ?? {}), ...body.checklist };
      const at = ctx.nowIso();
      const row = await ctx.tx(async (q) => {
        const u = await q.query<StepExecRow>(`UPDATE step_executions SET checklist = $2, checklist_saved_at = $3, revision = revision + 1 WHERE id = $1 AND revision = $4 AND state IN ('active','waiting') RETURNING ${SE_COLUMNS}`, [se.id, JSON.stringify(merged), at, body.expected_revision]);
        if (!u.rows.length) {
          const cur = (await q.query<{ revision: number }>("SELECT revision FROM step_executions WHERE id = $1", [se.id])).rows[0];
          throw new DomainError("VERSION_CONFLICT", "Bước đã thay đổi sau khi bạn mở (dữ liệu cũ); tải lại trước khi lưu", { currentVersion: cur?.revision, context: { current_revision: cur?.revision } });
        }
        await ctx.audit(q, { action: "run.checklist_saved", object_type: "process_run", object_id: rc.run.id, summary: `${rc.run.code} lưu nháp checklist bước ${stepDef.title ?? step} (chưa hoàn tất bước)`, after: { checklist: merged } });
        return u.rows[0];
      });
      ctx.emit({ to: [rc.run.owner_member_id, se.owner_member_id].filter(Boolean) as string[], type: "run.updated", data: { id: rc.run.id } });
      return { status: 200, body: { data: { step_execution_id: row.id, revision: row.revision, checklist: row.checklist, checklist_saved_at: iso(row.checklist_saved_at), completed: false, missing_evidence: missingEvidence(stepDef, row.evidence).map(evLabel), missing_checklist: missingChecklist(stepDef, row.checklist).map((k) => ({ key: k, label: stepDef.checklist?.find((c) => c.key === k)?.label ?? k })), note: "Đã lưu nháp checklist. Bước CHƯA hoàn tất; dấu tích không thay thế bằng chứng." }, meta: ctx.meta({ version: row.revision }) } };
    }, { required: true })
  );

  /** Gắn bằng chứng cho bước hiện tại (append-only step_evidence + giá trị trên bước). Bằng chứng ngoài hệ ghi "chưa xác minh" khi chưa kết nối. */
  app.post("/api/v1/runs/:id/steps/:step/evidence", async (req, reply) =>
    withIdempotency(req, reply, "POST /runs/:id/steps/:step/evidence", async () => {
      const ctx = req.ctx;
      ctx.require("sop.run");
      const { id, step } = req.params as { id: string; step: string };
      const body = z.strictObject({ expected_revision: z.number().int().min(1), evidence_key: zKey, ref: z.string().trim().min(1).max(300) }).parse(req.body ?? {});
      const rc = await requireRun(ctx, id);
      const { se, stepDef } = await currentExec(ctx, rc, step);
      if (!canActOnStep(ctx, rc, se)) throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách bước, người phụ trách lượt chạy hoặc chủ quy trình được gắn bằng chứng");
      if (!stepDef.evidence?.includes(body.evidence_key)) throw new DomainError("VALIDATION_FAILED", "Bằng chứng này không thuộc bước hiện tại", { fieldErrors: { evidence_key: "Không có trong định nghĩa bước" } });
      const err = checkEvidenceValue(stepDef, body.evidence_key, body.ref);
      if (err) throw new DomainError("VALIDATION_FAILED", err, { fieldErrors: { ref: err } });
      const at = ctx.nowIso();
      const src = evidenceSource(body.evidence_key);
      const evidence = { ...(se.evidence ?? {}), [body.evidence_key]: body.ref.trim() };
      const row = await ctx.tx(async (q) => {
        const u = await q.query<StepExecRow>(`UPDATE step_executions SET evidence = $2, revision = revision + 1 WHERE id = $1 AND revision = $3 AND state IN ('active','waiting') RETURNING ${SE_COLUMNS}`, [se.id, JSON.stringify(evidence), body.expected_revision]);
        if (!u.rows.length) {
          const cur = (await q.query<{ revision: number }>("SELECT revision FROM step_executions WHERE id = $1", [se.id])).rows[0];
          throw new DomainError("VERSION_CONFLICT", "Bước đã thay đổi sau khi bạn mở (dữ liệu cũ); tải lại trước khi gắn bằng chứng", { currentVersion: cur?.revision, context: { current_revision: cur?.revision } });
        }
        await q.query("INSERT INTO step_evidence (id, tenant_id, run_id, step_id, evidence_key, ref, source_system, is_simulated, added_by, added_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("sev"), ctx.tenant.id, rc.run.id, step, body.evidence_key, body.ref.trim(), src, src !== "app06" || ctx.isDemoTenant, ctx.member.id, at]);
        await ctx.audit(q, { action: "run.evidence_added", object_type: "process_run", object_id: rc.run.id, summary: `${rc.run.code} gắn ${labelOf(EVIDENCE_LABEL, body.evidence_key)} cho bước ${stepDef.title ?? step}` });
        return u.rows[0];
      });
      ctx.emit({ to: [rc.run.owner_member_id, se.owner_member_id].filter(Boolean) as string[], type: "run.updated", data: { id: rc.run.id } });
      return { status: 201, body: { data: { step_execution_id: row.id, revision: row.revision, evidence: row.evidence, missing_evidence: missingEvidence(stepDef, row.evidence).map(evLabel), verified: false, verify_note: src === "app06" ? "Nhập trong ứng dụng" : "Chưa xác minh với hệ nguồn (chưa kết nối)" }, meta: ctx.meta({ version: row.revision }) } };
    }, { required: true })
  );

  /** Hoàn thành bước: kiểm bằng chứng + checklist + dữ liệu mới nhất; KHÔNG tự đánh dấu thành công khi thiếu (AC26). */
  app.post("/api/v1/runs/:id/steps/:step/complete", async (req, reply) =>
    withIdempotency(req, reply, "POST /runs/:id/steps/:step/complete", async () => {
      const ctx = req.ctx;
      ctx.require("sop.run");
      const { id, step } = req.params as { id: string; step: string };
      const body = z.strictObject({ expected_revision: z.number().int().min(1), evidence_refs: z.record(zKey, z.string().trim().max(300)).optional(), checklist: z.record(zKey, z.boolean()).optional(), branch: z.string().max(60).optional(), result: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const rc = await requireRun(ctx, id);
      const { se, stepDef } = await currentExec(ctx, rc, step);
      if (!canActOnStep(ctx, rc, se)) throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách bước, người phụ trách lượt chạy hoặc chủ quy trình được hoàn tất bước");
      if (se.revision !== body.expected_revision) throw new DomainError("VERSION_CONFLICT", "Dữ liệu bước đã cũ (có người cập nhật sau khi bạn mở); tải lại rồi hoàn tất", { currentVersion: se.revision, context: { current_revision: se.revision } });
      const def = rc.run.pinned_definition as SopDefinition;
      const evidence = { ...(se.evidence ?? {}) };
      const added: [string, string][] = [];
      for (const [k, val] of Object.entries(body.evidence_refs ?? {})) {
        if (!stepDef.evidence?.includes(k)) throw new DomainError("VALIDATION_FAILED", "Bằng chứng không thuộc bước này", { fieldErrors: { [`evidence_refs.${k}`]: "Không có trong định nghĩa bước" } });
        if (!val.trim()) continue;
        const err = checkEvidenceValue(stepDef, k, val);
        if (err) throw new DomainError("VALIDATION_FAILED", err, { fieldErrors: { [`evidence_refs.${k}`]: err } });
        evidence[k] = val.trim();
        added.push([k, val.trim()]);
      }
      const keys = new Set((stepDef.checklist ?? []).map((c) => c.key));
      const badC = Object.keys(body.checklist ?? {}).filter((k) => !keys.has(k));
      if (badC.length) throw new DomainError("VALIDATION_FAILED", "Mục checklist không thuộc bước này", { fieldErrors: Object.fromEntries(badC.map((k) => [`checklist.${k}`, "Không có trong biểu mẫu"])) });
      const checklist = { ...(se.checklist ?? {}), ...(body.checklist ?? {}) };
      const missE = missingEvidence(stepDef, evidence);
      const missC = missingChecklist(stepDef, checklist);
      const cLabel = (k: string) => stepDef.checklist?.find((c) => c.key === k)?.label ?? k;
      if (missE.length) throw new DomainError("EVIDENCE_INSUFFICIENT", `Chưa hoàn tất được bước "${stepDef.title ?? step}": còn thiếu bằng chứng ${missE.map((k) => labelOf(EVIDENCE_LABEL, k)).join(", ")}. Dấu tích checklist không thay thế bằng chứng.`, { context: { step_id: step, missing: missE.map(evLabel), missing_checklist: missC.map((k) => ({ key: k, label: cLabel(k) })) } });
      if (missC.length) throw new DomainError("GATE_FAILED", `Chưa hoàn tất được bước "${stepDef.title ?? step}": còn mục checklist bắt buộc ${missC.map(cLabel).join(", ")}`, { context: { step_id: step, missing: missC.map((k) => ({ key: k, label: cLabel(k) })) } });
      if (["unknown", "pending"].includes(se.external_state)) throw new DomainError("OUTCOME_UNKNOWN", "Việc Workspace của bước đang ở trạng thái chưa rõ; tra cứu theo mã tham chiếu trước khi hoàn tất", { context: { external_ref: se.external_ref } });
      let branch: string | null = null;
      if (stepDef.branches?.length) {
        if (!body.branch || !stepDef.branches.some((b) => b.condition === body.branch)) throw new DomainError("VALIDATION_FAILED", "Chọn kết quả nhánh của bước kiểm tra", { fieldErrors: { branch: "Bắt buộc, theo nhánh đã khai báo" } });
        branch = body.branch;
      }
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const run = (await q.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM process_runs r WHERE r.id = $1 FOR UPDATE`, [rc.run.id])).rows[0];
        if (run.revision !== rc.run.revision || run.current_step_id !== step) throw new DomainError("VERSION_CONFLICT", "Lượt chạy đã thay đổi sau khi bạn mở; tải lại", { currentVersion: run.revision });
        const u = await q.query<{ revision: number }>("UPDATE step_executions SET state = 'completed', checklist = $2, evidence = $3, branch_taken = $4, result = $5, completed_at = $6, completed_by = $7, revision = revision + 1 WHERE id = $1 AND revision = $8 AND state IN ('active','waiting') RETURNING revision", [se.id, JSON.stringify(checklist), JSON.stringify(evidence), branch, body.result ?? null, at, ctx.member.id, body.expected_revision]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Bước đã thay đổi sau khi bạn mở; tải lại");
        for (const [k, val] of added) {
          const src = evidenceSource(k);
          await q.query("INSERT INTO step_evidence (id, tenant_id, run_id, step_id, evidence_key, ref, source_system, is_simulated, added_by, added_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("sev"), ctx.tenant.id, run.id, step, k, val, src, src !== "app06" || ctx.isDemoTenant, ctx.member.id, at]);
        }
        const attempts = { ...(run.attempts ?? {}) };
        let state: string;
        let outcome: string | null = null;
        let nextId: string | null = null;
        let nextOwner: string | null = null;
        if (stepDef.terminal) {
          state = "completed";
          outcome = stepDef.outcome ?? "completed";
        } else {
          const target = nextStepAfter(def, step, branch);
          if (!target) throw new DomainError("SOP_GRAPH_INVALID", `Bước "${stepDef.title ?? step}" không có bước tiếp trong định nghĩa đã ghim`);
          const routed = routeInto(def, target, attempts);
          state = runStateForStep(routed.step);
          const ne = await insertStepExecution(q, { tenantId: ctx.tenant.id, run, step: routed.step, attempt: routed.attempt, sopOwner: rc.sop.owner_member_id, at, state: state === "waiting" ? "waiting" : "active" });
          nextId = routed.step.id;
          nextOwner = ne.owner_member_id;
        }
        assertRunTransition(run.state, state);
        const ru = await q.query<{ revision: number }>("UPDATE process_runs SET state = $2, current_step_id = $3, outcome = $4, attempts = $5, completed_at = $6, revision = revision + 1 WHERE id = $1 RETURNING revision", [run.id, state, nextId, outcome, JSON.stringify(attempts), state === "completed" ? at : null]);
        const nextTitle = nextId ? stepOf(def, nextId)?.title ?? nextId : null;
        await ctx.audit(q, { action: "run.step_completed", object_type: "process_run", object_id: run.id, summary: `${run.code} hoàn tất ${stepDef.title ?? step}${branch ? ` (nhánh ${branch})` : ""}${nextTitle ? ` → ${nextTitle}` : ""}`, before: { state: run.state, current_step_id: step }, after: { state, current_step_id: nextId, outcome } });
        await ctx.outbox(q, { aggregate_type: "process_run", aggregate_id: run.id, aggregate_version: ru.rows[0].revision, type: "StepCompleted", payload: { run_id: run.id, step_id: step, attempt: se.attempt, branch, next_step_id: nextId, run_state: state } });
        if (state === "completed") await ctx.audit(q, { action: "run.completed", object_type: "process_run", object_id: run.id, summary: `${run.code} hoàn tất quy trình (${labelOf(OUTCOME_LABEL, outcome)}); không đổi lead/cơ hội/thanh toán` });
        if (nextOwner && nextOwner !== ctx.member.id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [nextOwner], category: "sop", kind: "run.step", title: `${run.code}: tới lượt bạn ở bước ${nextTitle}`, link: `/runs/${run.id}`, object_type: "process_run", object_id: `${run.id}:${nextId}:${attempts[nextId!]}`, actor_member_id: ctx.member.id, at });
        return { state, outcome, nextId, nextTitle, nextOwner, revision: ru.rows[0].revision };
      });
      ctx.emit({ to: [...new Set([rc.run.owner_member_id, se.owner_member_id, out.nextOwner].filter(Boolean) as string[])], type: "run.updated", data: { id: rc.run.id } });
      return { status: 200, body: { data: { run_id: rc.run.id, step_id: step, completed: true, run_state: out.state, run_state_label: RUN_STATE[out.state]?.label ?? out.state, next_step_id: out.nextId, next_step_title: out.nextTitle, outcome: out.outcome, outcome_label: out.outcome ? labelOf(OUTCOME_LABEL, out.outcome) : null, revision: out.revision, note: NO_BUSINESS_EFFECT }, meta: ctx.meta({ version: out.revision }) } };
    }, { required: true })
  );

  /** "Mở việc ở Workspace": tạo hoặc tra cứu theo external_ref (không tạo trùng; timeout → chưa rõ, lần sau tra cứu trước) (AC25). */
  app.post("/api/v1/runs/:id/steps/:step/workspace-task", async (req, reply) =>
    withIdempotency(req, reply, "POST /runs/:id/steps/:step/workspace-task", async () => {
      const ctx = req.ctx;
      ctx.require("sop.run");
      const { id, step } = req.params as { id: string; step: string };
      z.strictObject({}).parse(req.body ?? {});
      const rc = await requireRun(ctx, id);
      const { se, stepDef } = await currentExec(ctx, rc, step);
      if (!canActOnStep(ctx, rc, se)) throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách bước hoặc chủ quy trình mở việc ở Workspace");
      const at = ctx.nowIso();
      const object = { type: "step_execution", id: se.id };
      const out = await ctx.tx(async (q) => {
        const cur = (await q.query<StepExecRow>(`SELECT ${SE_COLUMNS} FROM step_executions WHERE id = $1 FOR UPDATE`, [se.id])).rows[0];
        if (["accepted", "completed"].includes(cur.external_state) && cur.external_id) return { outcome: "existing", external_state: cur.external_state, external_id: cur.external_id, looked_up: false, created: false };
        let lookedUp = false;
        if (["unknown", "pending"].includes(cur.external_state)) {
          lookedUp = true;
          const lk = await lookupExternal(q, { tenantId: ctx.tenant.id, kind: "workspace", operation: "create_task", requestKey: cur.external_ref, object, actor: ctx.member.id, at });
          if (lk.found) {
            await q.query("UPDATE step_executions SET external_state = $2, external_id = $3, revision = revision + 1 WHERE id = $1", [cur.id, lk.state === "completed" ? "completed" : "accepted", lk.external_id]);
            await ctx.audit(q, { action: "run.workspace_task_lookup", object_type: "process_run", object_id: rc.run.id, summary: `${rc.run.code} tra cứu ${cur.external_ref}: đã có việc ${lk.external_id} (không tạo lại)` });
            return { outcome: "found_by_lookup", external_state: lk.state === "completed" ? "completed" : "accepted", external_id: lk.external_id, looked_up: true, created: false };
          }
        }
        await q.query("UPDATE step_executions SET external_state = 'pending' WHERE id = $1", [cur.id]);
        const title = `${rc.run.code} · ${stepDef.title ?? step}`;
        const call = await callExternal(q, { tenantId: ctx.tenant.id, kind: "workspace", operation: "create_task", requestKey: cur.external_ref, object, actor: ctx.member.id, at, payload: { title, run_code: rc.run.code, step_id: step, assignee_member_id: cur.owner_member_id, external_ref: cur.external_ref }, exec: () => ({ external_id: `TASK-${cur.external_ref.replace(/:/g, "-")}`, state: "accepted", data: { title, is_simulated: true } }) });
        const nextState = call.outcome === "ok" ? (call.state === "completed" ? "completed" : "accepted") : call.outcome === "timeout" ? "unknown" : "not_requested";
        await q.query("UPDATE step_executions SET external_state = $2, external_id = COALESCE($3, external_id), revision = revision + 1 WHERE id = $1", [cur.id, nextState, call.external_id]);
        await ctx.audit(q, { action: "run.workspace_task", object_type: "process_run", object_id: rc.run.id, summary: `${rc.run.code} gửi tạo việc ${cur.external_ref} tới Workspace (mô phỏng): ${call.outcome === "ok" ? `đã nhận ${call.external_id}` : call.outcome === "timeout" ? "hết thời gian chờ, trạng thái chưa rõ" : "nhà cung cấp trả lỗi"}` });
        if (call.outcome === "ok") await ctx.outbox(q, { aggregate_type: "process_run", aggregate_id: rc.run.id, aggregate_version: rc.run.revision, type: "TaskRequested", payload: { run_id: rc.run.id, step_id: step, external_ref: cur.external_ref, external_id: call.external_id } });
        return { outcome: call.outcome === "ok" ? "created" : call.outcome, external_state: nextState, external_id: call.external_id, looked_up: lookedUp, created: call.outcome === "ok", error: call.error };
      });
      ctx.emit({ to: [rc.run.owner_member_id, se.owner_member_id].filter(Boolean) as string[], type: "run.updated", data: { id: rc.run.id } });
      const msg = out.outcome === "timeout" ? "Hết thời gian chờ Workspace: trạng thái chưa rõ. Lần bấm sau hệ thống tra cứu theo mã tham chiếu trước khi tạo lại." : out.outcome === "error" ? "Workspace (mô phỏng) trả lỗi; chưa có việc nào được tạo, có thể thử lại." : out.outcome === "existing" ? "Việc đã có ở Workspace; không tạo thêm." : out.outcome === "found_by_lookup" ? "Tra cứu theo mã tham chiếu: việc đã có, không tạo lại." : "Đã tạo việc ở Workspace (mô phỏng, chưa đồng bộ thật).";
      return { status: 200, body: { data: { ...out, external_ref: se.external_ref, external_state_label: EXTERNAL_STATE[out.external_state]?.label ?? out.external_state, message: msg, connection: "Chưa đồng bộ thật · mô phỏng" }, meta: ctx.meta({ warnings: out.outcome === "timeout" ? [msg] : [] }) } };
    }, { required: true })
  );

  /** Tra cứu việc Workspace theo external_ref (bắt buộc trước khi tạo lại sau timeout). */
  app.post("/api/v1/runs/:id/steps/:step/workspace-task/lookup", async (req, reply) =>
    withIdempotency(req, reply, "POST /runs/:id/steps/:step/workspace-task/lookup", async () => {
      const ctx = req.ctx;
      ctx.require("sop.run");
      const { id, step } = req.params as { id: string; step: string };
      z.strictObject({}).parse(req.body ?? {});
      const rc = await requireRun(ctx, id);
      const { se } = await currentExec(ctx, rc, step);
      if (!canActOnStep(ctx, rc, se)) throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách bước hoặc chủ quy trình tra cứu việc");
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const lk = await lookupExternal(q, { tenantId: ctx.tenant.id, kind: "workspace", operation: "create_task", requestKey: se.external_ref, object: { type: "step_execution", id: se.id }, actor: ctx.member.id, at });
        let state = se.external_state;
        if (lk.found) state = lk.state === "completed" ? "completed" : "accepted";
        else if (["unknown", "pending"].includes(se.external_state)) state = "not_requested";
        if (state !== se.external_state || (lk.found && lk.external_id !== se.external_id)) {
          await q.query("UPDATE step_executions SET external_state = $2, external_id = COALESCE($3, external_id), revision = revision + 1 WHERE id = $1", [se.id, state, lk.external_id]);
          await ctx.audit(q, { action: "run.workspace_task_lookup", object_type: "process_run", object_id: rc.run.id, summary: `${rc.run.code} tra cứu ${se.external_ref}: ${lk.found ? `có việc ${lk.external_id}` : "chưa có việc, được phép tạo lại"}` });
        }
        return { found: lk.found, external_id: lk.external_id, external_state: state };
      });
      ctx.emit({ to: [rc.run.owner_member_id, se.owner_member_id].filter(Boolean) as string[], type: "run.updated", data: { id: rc.run.id } });
      return { status: 200, body: { data: { ...out, external_ref: se.external_ref, external_state_label: EXTERNAL_STATE[out.external_state]?.label ?? out.external_state }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/runs/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /runs/:id/cancel", async () => {
      const ctx = req.ctx;
      ctx.require("sop.run");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, expected_revision: z.number().int().min(1) }).parse(req.body ?? {});
      const rc = await requireRun(ctx, id);
      if (!OPEN.includes(rc.run.state)) throw new DomainError("CONFLICT", `${rc.run.code} đã kết thúc`);
      if (!canActOnStep(ctx, rc, null)) throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách lượt chạy hoặc chủ quy trình được huỷ");
      const at = ctx.nowIso();
      const rev = await ctx.tx(async (q) => {
        const run = (await q.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM process_runs r WHERE r.id = $1 FOR UPDATE`, [rc.run.id])).rows[0];
        if (run.revision !== body.expected_revision) throw new DomainError("VERSION_CONFLICT", "Lượt chạy đã thay đổi sau khi bạn mở", { currentVersion: run.revision });
        assertRunTransition(run.state, "cancelled");
        const r = await q.query<{ revision: number }>("UPDATE process_runs SET state = 'cancelled', cancel_reason = $2, completed_at = $3, revision = revision + 1 WHERE id = $1 RETURNING revision", [run.id, body.reason, at]);
        await q.query("UPDATE step_executions SET state = 'cancelled', revision = revision + 1 WHERE run_id = $1 AND state IN ('active','waiting','pending')", [run.id]);
        await ctx.audit(q, { action: "run.cancelled", object_type: "process_run", object_id: run.id, summary: `Huỷ ${run.code}`, reason: body.reason, before: { state: run.state }, after: { state: "cancelled" } });
        await ctx.outbox(q, { aggregate_type: "process_run", aggregate_id: run.id, aggregate_version: r.rows[0].revision, type: "ProcessRunCancelled", payload: { run_id: run.id } });
        return r.rows[0].revision;
      });
      ctx.emit({ to: [rc.run.owner_member_id].filter(Boolean) as string[], type: "run.updated", data: { id: rc.run.id } });
      return { status: 200, body: { data: { id: rc.run.id, state: "cancelled", revision: rev, note: "Việc đã tạo ở Workspace (nếu có) cần xử lý tại Workspace; hệ này không tự huỷ việc bên ngoài." }, meta: ctx.meta({ version: rev }) } };
    }, { required: true })
  );

  /** Đề xuất chuyển lượt chạy sang bản hiện hành mới: nêu bước đã xong, mapping bước còn lại, rủi ro, người duyệt, lý do (AC24). */
  app.post("/api/v1/runs/:id/migrations", async (req, reply) =>
    withIdempotency(req, reply, "POST /runs/:id/migrations", async () => {
      const ctx = req.ctx;
      ctx.requireAny("sop.run", "sop.design");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ to_definition_id: z.string().max(80), step_mapping: z.record(zKey, zKey.nullable()).optional(), risk: z.string().trim().min(5).max(500), reason: zReason }).parse(req.body ?? {});
      const rc = await requireRun(ctx, id);
      if (!OPEN.includes(rc.run.state)) throw new DomainError("CONFLICT", `${rc.run.code} đã kết thúc; không chuyển phiên bản`);
      const to = await requireSop(ctx, body.to_definition_id);
      if (to.sop.code !== rc.sop.code) throw new DomainError("VALIDATION_FAILED", "Chỉ chuyển sang phiên bản khác của cùng SOP", { fieldErrors: { to_definition_id: "Khác SOP" } });
      if (to.sop.id === rc.run.sop_definition_id) throw new DomainError("VALIDATION_FAILED", "Lượt chạy đang dùng đúng phiên bản này", { fieldErrors: { to_definition_id: "Trùng phiên bản đang ghim" } });
      if (to.state !== "current") throw new DomainError("CONFLICT", `Chỉ chuyển sang bản hiện hành; ${to.sop.code}/${to.sop.version_label} đang "${SOP_STATE[to.state]?.label ?? to.state}"`, { context: { state: to.state } });
      if ((await ctx.q("SELECT 1 FROM run_migrations WHERE run_id = $1 AND status = 'pending'", [rc.run.id])).length) throw new DomainError("CONFLICT", "Đã có đề xuất chuyển phiên bản đang chờ duyệt cho lượt chạy này");
      const done = [...new Set((await ctx.q<{ step_id: string }>("SELECT step_id FROM step_executions WHERE run_id = $1 AND state = 'completed'", [rc.run.id])).map((r) => r.step_id))];
      const toIds = new Set(to.sop.definition.steps.map((s) => s.id));
      const remaining = rc.run.pinned_definition.steps.map((s) => s.id).filter((s) => !done.includes(s) || s === rc.run.current_step_id);
      const mapping: Record<string, string | null> = {};
      for (const sid of remaining) {
        const v = body.step_mapping?.[sid];
        const m = v === undefined ? (toIds.has(sid) ? sid : null) : v;
        if (m && !toIds.has(m)) throw new DomainError("VALIDATION_FAILED", `Bước "${m}" không có trong ${to.sop.version_label}`, { fieldErrors: { [`step_mapping.${sid}`]: "Không có trong bản đích" } });
        mapping[sid] = m;
      }
      if (rc.run.current_step_id && !mapping[rc.run.current_step_id]) throw new DomainError("VALIDATION_FAILED", "Bước hiện tại phải có bước tương ứng ở bản mới", { fieldErrors: { [`step_mapping.${rc.run.current_step_id}`]: "Bắt buộc" } });
      let reviewers = [to.sop.owner_member_id ?? to.doc.owner_member_id].filter(Boolean) as string[];
      if (reviewers[0] === ctx.member.id) reviewers = [to.doc.deputy_member_id, to.doc.owner_member_id].filter((x): x is string => Boolean(x) && x !== ctx.member.id);
      if (!reviewers.length) throw new DomainError("SEGREGATION_VIOLATION", "Không có người duyệt khác người đề xuất cho SOP này");
      const hash = migrationHash(rc.run, to.sop.definition_hash, mapping, body.risk);
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "MIG");
        const mid = newId("mig");
        await q.query("INSERT INTO run_migrations (id, tenant_id, code, run_id, from_definition_id, to_definition_id, completed_steps, step_mapping, risk, reason, status, proposed_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,$12)", [mid, ctx.tenant.id, code, rc.run.id, rc.run.sop_definition_id, to.sop.id, done, JSON.stringify(mapping), body.risk, body.reason, ctx.member.id, at]);
        const apr = await createApproval(q, ctx, { object_type: "run_migration", object_id: mid, content_hash: hash, revision: rc.run.revision, title: `${rc.run.code} · chuyển ${rc.sop.code}/${rc.sop.version_label} → ${to.sop.version_label}`, summary: body.reason, reviewers, author_member_id: ctx.member.id, policy: { id: "apol_sop", require_separate_author: true, policy_version: 1 } });
        await q.query("UPDATE run_migrations SET approval_id = $2 WHERE id = $1", [mid, apr.id]);
        await ctx.audit(q, { action: "run.migration_proposed", object_type: "process_run", object_id: rc.run.id, summary: `${code}: đề xuất chuyển ${rc.run.code} từ ${rc.sop.version_label} sang ${to.sop.version_label} (chờ ${apr.code}); lượt chạy vẫn giữ ${rc.sop.version_label}`, reason: body.reason, after: { mapping, completed_steps: done, risk: body.risk } });
        await ctx.outbox(q, { aggregate_type: "process_run", aggregate_id: rc.run.id, aggregate_version: rc.run.revision, type: "RunMigrationProposed", payload: { run_id: rc.run.id, migration_id: mid, approval_id: apr.id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: reviewers, category: "approval", kind: "run_migration", title: `${apr.code}: duyệt chuyển ${rc.run.code} sang ${to.sop.version_label}`, link: `/runs/${rc.run.id}`, object_type: "run_migration", object_id: mid, actor_member_id: ctx.member.id, at });
        return { id: mid, code, approval: { id: apr.id, code: apr.code, content_hash: hash, reviewers } };
      });
      ctx.emit({ to: reviewers, type: "approval.updated", data: { id: out.approval.id } });
      ctx.emit({ to: [rc.run.owner_member_id].filter(Boolean) as string[], type: "run.updated", data: { id: rc.run.id } });
      return { status: 201, body: { data: { ...out, run_id: rc.run.id, status: "pending", completed_steps: done, step_mapping: mapping, note: `${rc.run.code} vẫn giữ ${rc.sop.version_label} cho tới khi đề xuất được duyệt` }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Quyết định đề xuất chuyển phiên bản (dùng lib decideApproval: tách tác giả, hash đang xem, người duyệt). */
  app.post("/api/v1/run-migrations/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /run-migrations/:id/decide", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approve", "reject", "request_changes"]), version_hash: z.string().max(100), reason: zReason }).parse(req.body ?? {});
      const m = (await ctx.q<{ id: string; run_id: string; approval_id: string | null }>("SELECT id, run_id, approval_id FROM run_migrations WHERE id = $1 OR code = $1", [id]))[0];
      if (!m || !m.approval_id) throw new DomainError("NOT_FOUND");
      await requireRun(ctx, m.run_id);
      const r = await decideApproval(ctx, m.approval_id, body);
      const st = (await ctx.q<{ status: string }>("SELECT status FROM run_migrations WHERE id = $1", [m.id]))[0];
      ctx.emit({ to: "tenant", type: "run.updated", data: { id: m.run_id } });
      return { status: 200, body: { data: { approval_id: m.approval_id, approval_state: r.state, migration_status: st?.status ?? null, run_id: m.run_id }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- ngoại lệ (M23, AC27)

  async function exceptionRows(ctx: Ctx) {
    const runs = await visibleRuns(ctx);
    const byId = new Map(runs.map((r) => [r.run.id, r]));
    const rows = await ctx.q<{ id: string; code: string; run_id: string; step_id: string; title: string; description: string; evidence: string | null; risk: string | null; valid_until: Date | null; approver_member_id: string | null; status: string; decided_by: string | null; decided_at: Date | null; decision_reason: string | null; created_by: string; created_at: Date; version: number }>("SELECT id, code, run_id, step_id, title, description, evidence, risk, valid_until, approver_member_id, status, decided_by, decided_at, decision_reason, created_by, created_at, version FROM sop_exceptions ORDER BY created_at DESC");
    return { rows: rows.filter((r) => byId.has(r.run_id)), byId };
  }

  app.get("/api/v1/sop-exceptions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("sop.read");
    const qy = z.object({ status: z.string().max(20).optional(), run_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const { rows, byId } = await exceptionRows(ctx);
    let list = rows;
    if (qy.status) list = list.filter((r) => r.status === qy.status);
    if (qy.run_id) list = list.filter((r) => r.run_id === qy.run_id);
    const members = await membersLite(ctx, list.flatMap((r) => [r.approver_member_id, r.decided_by, r.created_by]));
    const now = ctx.now().getTime();
    const items = list.map((r) => {
      const rc = byId.get(r.run_id)!;
      const st = stepOf(rc.run.pinned_definition, r.step_id);
      const expired = r.valid_until ? new Date(r.valid_until).getTime() <= now : false;
      const decideReason = r.status !== "open" ? "Ngoại lệ đã có quyết định" : expired ? "Ngoại lệ đã quá hạn hiệu lực" : !ctx.has("sop.exception.decide") ? "Vai trò của bạn không có quyền duyệt ngoại lệ" : r.approver_member_id !== ctx.member.id ? "Chỉ người duyệt được chỉ định quyết định" : r.created_by === ctx.member.id ? "Người tạo không tự duyệt" : null;
      return {
        id: r.id, code: r.code, title: r.title, description: r.description, evidence: r.evidence, risk: r.risk,
        run: { id: rc.run.id, code: rc.run.code, state: rc.run.state }, sop: { id: rc.sop.id, code: rc.sop.code, version_label: rc.sop.version_label },
        step: { id: r.step_id, title: st?.title ?? r.step_id }, valid_until: iso(r.valid_until), expired,
        approver: lite(members, r.approver_member_id), status: r.status, status_label: EXCEPTION_STATUS[r.status]?.label ?? r.status,
        decided_by: lite(members, r.decided_by), decided_at: iso(r.decided_at), decision_reason: r.decision_reason, created_by: lite(members, r.created_by), created_at: iso(r.created_at), version: r.version,
        scope_note: `Chỉ áp dụng ${rc.run.code} · ${st?.title ?? r.step_id}; không đổi SOP chung hay lượt chạy khác`,
        can_decide: { ok: !decideReason, reason: decideReason }
      };
    });
    return sendOk(reply, { items }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.post("/api/v1/sop-exceptions", async (req, reply) =>
    withIdempotency(req, reply, "POST /sop-exceptions", async () => {
      const ctx = req.ctx;
      ctx.require("sop.run");
      const body = z.strictObject({ run_id: z.string().max(80), step_id: zKey, title: z.string().trim().min(3).max(160), description: z.string().trim().min(5).max(1000), evidence: z.string().trim().max(300).optional(), risk: z.string().trim().max(300).optional(), valid_until: z.string().datetime({ offset: true }), approver_member_id: z.string().max(80).optional() }).parse(req.body ?? {});
      const rc = await requireRun(ctx, body.run_id);
      if (!OPEN.includes(rc.run.state)) throw new DomainError("CONFLICT", `${rc.run.code} đã kết thúc`);
      if (!stepOf(rc.run.pinned_definition, body.step_id)) throw new DomainError("VALIDATION_FAILED", "Bước không có trong định nghĩa đã ghim", { fieldErrors: { step_id: "Không có" } });
      if (Date.parse(body.valid_until) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn ngoại lệ phải ở tương lai", { fieldErrors: { valid_until: "Đã qua" } });
      const approver = body.approver_member_id ?? rc.sop.owner_member_id ?? rc.doc.owner_member_id;
      if (!approver || approver === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người duyệt ngoại lệ phải khác người tạo");
      const p = await memberPrincipal(ctx, approver).catch(() => null);
      if (!p || !rolePerms(p.roles).has("sop.exception.decide") || !(await canDocument(ctx, rc.doc, "read", [p]))) throw new DomainError("VALIDATION_FAILED", "Người duyệt không có quyền duyệt ngoại lệ hoặc không đọc được SOP", { fieldErrors: { approver_member_id: "Không đủ quyền" } });
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "EX");
        const xid = newId("ex");
        await q.query("INSERT INTO sop_exceptions (id, tenant_id, code, run_id, step_id, title, description, evidence, risk, valid_until, approver_member_id, status, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'open',$12,$13,1)", [xid, ctx.tenant.id, code, rc.run.id, body.step_id, body.title, body.description, body.evidence ?? null, body.risk ?? null, body.valid_until, approver, ctx.member.id, at]);
        await ctx.audit(q, { action: "sop_exception.created", object_type: "sop_exception", object_id: xid, summary: `${code} cho ${rc.run.code} · ${body.step_id} (chỉ lượt chạy này)` });
        await ctx.outbox(q, { aggregate_type: "sop_exception", aggregate_id: xid, type: "SopExceptionRaised", payload: { exception_id: xid, run_id: rc.run.id, step_id: body.step_id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [approver], category: "sop", kind: "sop_exception", title: `${code}: ngoại lệ chờ duyệt cho ${rc.run.code}`, link: "/sops/exceptions", object_type: "sop_exception", object_id: xid, actor_member_id: ctx.member.id, at });
        return { id: xid, code };
      });
      ctx.emit({ to: [approver], type: "sop.updated", data: { id: out.id } });
      return { status: 201, body: { data: { ...out, status: "open" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Duyệt/từ chối ngoại lệ: CHỈ đổi bản ghi ngoại lệ của đúng run/step (AC27). */
  app.post("/api/v1/sop-exceptions/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /sop-exceptions/:id/decide", async () => {
      const ctx = req.ctx;
      ctx.require("sop.exception.decide");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approve", "reject"]), reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const ex = (await ctx.q<{ id: string; code: string; run_id: string; step_id: string; status: string; valid_until: Date | null; approver_member_id: string | null; created_by: string; version: number }>("SELECT id, code, run_id, step_id, status, valid_until, approver_member_id, created_by, version FROM sop_exceptions WHERE id = $1 OR code = $1", [id]))[0];
      if (!ex) throw new DomainError("NOT_FOUND");
      const rc = await requireRun(ctx, ex.run_id);
      if (ex.approver_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người duyệt được chỉ định quyết định ngoại lệ này");
      if (ex.created_by === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người tạo ngoại lệ không tự duyệt");
      if (ex.status !== "open") throw new DomainError("ALREADY_DECIDED", undefined, { context: { status: ex.status } });
      if (ex.valid_until && new Date(ex.valid_until).getTime() <= ctx.now().getTime()) throw new DomainError("CONFLICT", "Ngoại lệ đã quá hạn hiệu lực; tạo ngoại lệ mới nếu vẫn cần");
      const status = body.decision === "approve" ? "approved" : "rejected";
      const at = ctx.nowIso();
      const v = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>("UPDATE sop_exceptions SET status = $2, decided_by = $3, decided_at = $4, decision_reason = $5, version = version + 1 WHERE id = $1 AND version = $6 AND status = 'open' RETURNING version", [ex.id, status, ctx.member.id, at, body.reason, body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Ngoại lệ đã thay đổi sau khi bạn mở", { currentVersion: ex.version });
        await ctx.audit(q, { action: `sop_exception.${body.decision}`, object_type: "sop_exception", object_id: ex.id, summary: `${ex.code} ${status === "approved" ? "được duyệt" : "bị từ chối"}: chỉ áp ${rc.run.code} · ${ex.step_id}; SOP chung và lượt chạy khác không đổi`, reason: body.reason, before: { status: ex.status }, after: { status, run_id: ex.run_id, step_id: ex.step_id } });
        await ctx.outbox(q, { aggregate_type: "sop_exception", aggregate_id: ex.id, aggregate_version: u.rows[0].version, type: "SopExceptionDecided", payload: { exception_id: ex.id, run_id: ex.run_id, step_id: ex.step_id, status } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [ex.created_by], category: "sop", kind: "sop_exception.decided", title: `${ex.code} ${status === "approved" ? "đã được duyệt (chỉ lượt chạy này)" : "bị từ chối"}`, link: `/runs/${ex.run_id}`, object_type: "sop_exception", object_id: `${ex.id}:${status}`, actor_member_id: ctx.member.id, at });
        return u.rows[0].version;
      });
      ctx.emit({ to: [ex.created_by, rc.run.owner_member_id].filter(Boolean) as string[], type: "sop.updated", data: { id: ex.id } });
      return { status: 200, body: { data: { id: ex.id, code: ex.code, status, version: v, scope_note: `Chỉ áp dụng ${rc.run.code}; không đổi SOP chung hay lượt chạy khác` }, meta: ctx.meta({ version: v }) } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- đề xuất cải tiến (về nháp SOP mới)

  app.get("/api/v1/sop-improvements", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("sop.read");
    const sops = await visibleSops(ctx);
    const codes = new Set(sops.map((s) => s.sop.code));
    const rows = (await ctx.q<{ id: string; code: string; sop_code: string; title: string; problem: string; evidence: string | null; risk: string | null; target_version_id: string | null; from_exception_id: string | null; status: string; reviewer_member_id: string | null; created_by: string; created_at: Date; version: number }>("SELECT id, code, sop_code, title, problem, evidence, risk, target_version_id, from_exception_id, status, reviewer_member_id, created_by, created_at, version FROM sop_improvements ORDER BY created_at DESC")).filter((r) => codes.has(r.sop_code));
    const exs = rows.some((r) => r.from_exception_id) ? await ctx.q<{ id: string; code: string }>("SELECT id, code FROM sop_exceptions WHERE id = ANY($1)", [rows.map((r) => r.from_exception_id).filter(Boolean)]) : [];
    const members = await membersLite(ctx, rows.flatMap((r) => [r.reviewer_member_id, r.created_by]));
    const items = rows.map((r) => {
      const target = r.target_version_id ? sops.find((s) => s.sop.version_id === r.target_version_id) : undefined;
      return { id: r.id, code: r.code, sop_code: r.sop_code, title: r.title, problem: r.problem, evidence: r.evidence, risk: r.risk, status: r.status, status_label: IMPROVEMENT_STATUS[r.status]?.label ?? r.status, target: target ? { sop_definition_id: target.sop.id, version_label: target.sop.version_label, state: target.state, state_label: SOP_STATE[target.state]?.label ?? target.state } : r.target_version_id ? { sop_definition_id: null, version_label: null, state: null, state_label: "Không trong phạm vi xem" } : null, from_exception: r.from_exception_id ? { id: r.from_exception_id, code: exs.find((x) => x.id === r.from_exception_id)?.code ?? null } : null, reviewer: lite(members, r.reviewer_member_id), created_by: lite(members, r.created_by), created_at: iso(r.created_at), version: r.version, sop_title: sops.find((s) => s.sop.code === r.sop_code)?.sop.title ?? r.sop_code };
    });
    return sendOk(reply, { items, sop_options: [...new Map(sops.map((s) => [s.sop.code, { code: s.sop.code, title: s.sop.title }])).values()] }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Tạo đề xuất cải tiến; tuỳ chọn tạo NHÁP SOP mới (phiên bản tài liệu nháp + định nghĩa nháp) để đi qua vòng biên soạn và duyệt. */
  app.post("/api/v1/sop-improvements", async (req, reply) =>
    withIdempotency(req, reply, "POST /sop-improvements", async () => {
      const ctx = req.ctx;
      ctx.requireAny("sop.run", "sop.design");
      const body = z.strictObject({ sop_code: z.string().trim().max(60), title: z.string().trim().min(3).max(160), problem: z.string().trim().min(5).max(1000), evidence: z.string().trim().max(500).optional(), risk: z.string().trim().max(300).optional(), from_exception_id: z.string().max(80).optional(), create_draft: z.boolean().optional() }).parse(req.body ?? {});
      const sops = await visibleSops(ctx, "s.code = $1", [body.sop_code]);
      if (!sops.length) throw new DomainError("NOT_FOUND");
      const base = sops.find((s) => s.state === "current") ?? sops[sops.length - 1];
      if (body.from_exception_id) {
        const ex = (await ctx.q<{ id: string; run_id: string }>("SELECT id, run_id FROM sop_exceptions WHERE id = $1 OR code = $1", [body.from_exception_id]))[0];
        if (!ex) throw new DomainError("NOT_FOUND", "Không có ngoại lệ này trong phạm vi");
        const rc = await requireRun(ctx, ex.run_id);
        if (rc.sop.code !== body.sop_code) throw new DomainError("VALIDATION_FAILED", "Ngoại lệ thuộc SOP khác", { fieldErrors: { from_exception_id: "Khác SOP" } });
        body.from_exception_id = ex.id;
      }
      let draftTarget: { version_id: string; sop_definition_id: string; version_label: string; created: boolean } | null = null;
      const existingDraft = sops.find((s) => s.state === "draft");
      if (body.create_draft) {
        ctx.require("sop.design");
        await requireDocument(ctx, base.doc.id, "edit");
        if (existingDraft) draftTarget = { version_id: existingDraft.sop.version_id, sop_definition_id: existingDraft.sop.id, version_label: existingDraft.sop.version_label, created: false };
      }
      const status = body.create_draft ? "accepted" : body.evidence?.trim() ? "pending_review" : "needs_evidence";
      const reviewer = base.sop.owner_member_id ?? base.doc.owner_member_id;
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q: Queryable) => {
        if (body.create_draft && !draftTarget) {
          const maxNo = (await q.query<{ n: number }>("SELECT COALESCE(max(version_no), 0)::int AS n FROM document_versions WHERE document_id = $1", [base.doc.id])).rows[0].n;
          const no = maxNo + 1;
          const baseV = (await q.query<{ content: string }>("SELECT content FROM document_versions WHERE id = $1", [base.sop.version_id])).rows[0];
          const verId = newId("ver");
          const sopId = newId("sop");
          const label = `v${no}`;
          const content = baseV?.content ?? "";
          await q.query("INSERT INTO document_versions (id, tenant_id, document_id, version_no, label, revision, content, content_hash, content_state, processing_state, index_state, author_member_id, change_reason, material_change, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,1,$6,$7,'draft','ready','none',$8,$9,false,$10,$10)", [verId, ctx.tenant.id, base.doc.id, no, label, content, versionHash(content), ctx.member.id, `Cải tiến: ${body.title}`, at]);
          await q.query("INSERT INTO sop_definitions (id, tenant_id, code, version_label, document_id, version_id, title, purpose, scope_label, owner_member_id, trigger, definition, definition_hash, validation, sla_policy_ref, state, is_demo, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'draft',$16,$17,$18,$18,1)", [sopId, ctx.tenant.id, base.sop.code, label, base.doc.id, verId, base.sop.title, base.sop.purpose, base.sop.scope_label, base.sop.owner_member_id, base.sop.trigger, JSON.stringify(base.sop.definition), base.sop.definition_hash, JSON.stringify(base.sop.validation ?? {}), base.sop.sla_policy_ref, base.sop.is_demo, ctx.member.id, at]);
          draftTarget = { version_id: verId, sop_definition_id: sopId, version_label: label, created: true };
          await ctx.audit(q, { action: "sop.draft_created", object_type: "sop_definition", object_id: sopId, summary: `Tạo nháp ${base.sop.code}/${label} từ ${base.sop.version_label} cho đề xuất cải tiến (chưa có hiệu lực)` });
        }
        const code = await nextCode(q, ctx.tenant.id, "CI");
        const cid = newId("ci");
        await q.query("INSERT INTO sop_improvements (id, tenant_id, code, sop_code, title, problem, evidence, risk, target_version_id, from_exception_id, status, reviewer_member_id, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,1)", [cid, ctx.tenant.id, code, body.sop_code, body.title, body.problem, body.evidence ?? null, body.risk ?? null, draftTarget?.version_id ?? null, body.from_exception_id ?? null, status, reviewer, ctx.member.id, at]);
        await ctx.audit(q, { action: "sop_improvement.created", object_type: "sop_improvement", object_id: cid, summary: `${code} cho ${body.sop_code}: ${body.title}${draftTarget ? ` → nháp ${draftTarget.version_label}` : ""} (không đổi SOP hiện hành)` });
        await ctx.outbox(q, { aggregate_type: "sop_improvement", aggregate_id: cid, type: "SopImprovementProposed", payload: { improvement_id: cid, sop_code: body.sop_code, target_version_id: draftTarget?.version_id ?? null } });
        if (reviewer) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [reviewer], category: "sop", kind: "sop_improvement", title: `${code}: đề xuất cải tiến ${body.sop_code}`, link: "/sops/exceptions", object_type: "sop_improvement", object_id: cid, actor_member_id: ctx.member.id, at });
        return { id: cid, code, status, draft: draftTarget };
      });
      ctx.emit({ to: "tenant", type: "sop.updated", data: { id: out.id } });
      return { status: 201, body: { data: { ...out, status_label: IMPROVEMENT_STATUS[out.status]?.label ?? out.status, note: "Đề xuất đi qua vòng biên soạn và duyệt; SOP hiện hành và lượt chạy đang mở không đổi." }, meta: ctx.meta() } };
    }, { required: true })
  );
}
