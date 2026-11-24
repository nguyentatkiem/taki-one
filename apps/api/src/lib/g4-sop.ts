/**
 * Thư viện riêng nhóm G4 (SOP, lượt chạy, đọc bắt buộc): nhãn hiển thị, nạp SOP/lượt chạy, quyền xem theo lib/access,
 * máy chạy bước (ghim phiên bản, bằng chứng, nhánh, giới hạn vòng lặp như dryRunSop), principal thành viên từ q (consumer/webhook).
 * Không thay lib dùng chung; logic thuần dùng packages/domain/src/sop.ts (validateSopGraph, dryRunSop, missingEvidence, missingChecklist, nextStepAfter).
 */
import type { Queryable } from "@taki/db";
import { DomainError, permissionsForRoles } from "@taki/contracts";
import { assertTransition, localParts, newId, startStep, validateSopGraph, type Principal, type SopDefinition, type SopIssue, type SopStep } from "@taki/domain";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../context";
import { iso } from "../http";
import { allowedActions, canSeeNonCurrent, decide, DOC_COLUMNS, loadAclSnapshot, visibleDocuments, type DocRow } from "./access";
import { nextCode } from "./serving";

// ------------------------------------------------------------------ nhãn hiển thị (nhãn, không phải số liệu)

export const ROLE_LABEL: Record<string, string> = {
  assigned_sales: "Sales phụ trách",
  sales_lead: "Trưởng nhóm Sales",
  receiving_owner: "Người nhận việc",
  hr: "Nhân sự phụ trách",
  hr_lead: "Trưởng Nhân sự",
  mentor: "Người hướng dẫn",
  new_employee: "Nhân viên mới",
  owner: "Chủ quy trình",
  reviewer: "Người duyệt"
};

export const EVIDENCE_LABEL: Record<string, string> = {
  crm_assignment_ref: "Sự kiện phân công CRM",
  crm_receipt_ref: "Biên nhận CRM",
  validation_result: "Kết quả kiểm tra dữ liệu",
  workspace_task_ref: "Việc bổ sung ở Workspace",
  escalation_ref: "Yêu cầu trưởng nhóm xử lý",
  crm_activity_ref: "Liên kết hoạt động CRM",
  next_action: "Bước tiếp",
  due_at: "Hạn bước tiếp",
  ack_ref: "Xác nhận của người nhận",
  account_request_ref: "Yêu cầu cấp tài khoản",
  meeting_ref: "Biên bản gặp người hướng dẫn",
  reading_ack_ref: "Xác nhận đã đọc tài liệu",
  probation_plan_ref: "Kế hoạch thử việc"
};

export const CONDITION_LABEL: Record<string, string> = {
  contact_data_complete: "Đủ thông tin liên hệ tối thiểu",
  otherwise: "Còn lại",
  default: "Còn lại",
  else: "Còn lại"
};

export const OUTCOME_LABEL: Record<string, string> = {
  completed: "Có bước tiếp, người phụ trách và bằng chứng",
  needs_human_resolution: "Chuyển trưởng nhóm xử lý"
};

export const TRIGGER_LABEL: Record<string, string> = {
  LeadAssigned: "CRM phát sự kiện phân công lead đã xác nhận",
  EmployeeOnboarded: "People ghi nhận nhân viên mới",
  Manual: "Khởi tạo thủ công"
};

export const INPUT_LABEL: Record<string, string> = {
  tenant_id: "Doanh nghiệp",
  lead_id: "Mã lead",
  owner_id: "Người phụ trách",
  assignment_version: "Phiên bản phân công",
  employee_id: "Mã nhân viên",
  start_date: "Ngày bắt đầu"
};

export const WAIT_LABEL: Record<string, string> = { data_updated: "Chờ dữ liệu được bổ sung" };

const OTHERWISE = new Set(["otherwise", "default", "else"]);
export const isOtherwise = (c: string) => OTHERWISE.has(c);

export function labelOf(map: Record<string, string>, key: string | null | undefined): string {
  if (!key) return "Chưa có";
  return map[key] ?? key;
}

/** Nhãn SLA: chỉ là tham chiếu policy có phiên bản; số phút do hệ nguồn cấu hình, không viết cứng. */
export function slaLabel(ref: string | null | undefined): { ref: string | null; label: string; minutes: null; minutes_reason: string } {
  if (!ref) return { ref: null, label: "Chưa gắn policy SLA", minutes: null, minutes_reason: "Chưa có tham chiếu policy SLA" };
  const sys = ref.split(".")[0];
  const sysLabel = sys === "CRM" ? "CRM" : sys === "PEOPLE" ? "People" : sys === "WORKSPACE" ? "Workspace" : sys;
  return { ref, label: `Theo policy ${sysLabel}`, minutes: null, minutes_reason: `Số phút đọc từ cấu hình ${sysLabel} có phiên bản lúc bắt đầu lượt chạy; ${sysLabel} chưa kết nối nên chưa có dữ liệu` };
}

// ------------------------------------------------------------------ SOP

export interface SopRow {
  id: string;
  code: string;
  version_label: string;
  document_id: string;
  version_id: string;
  title: string;
  purpose: string;
  scope_label: string;
  owner_member_id: string | null;
  trigger: string;
  definition: SopDefinition;
  definition_hash: string;
  validation: Record<string, unknown>;
  sla_policy_ref: string | null;
  state: string;
  is_demo: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
  version: number;
  v_state: string;
  v_label: string;
  v_no: number;
  v_effective_from: string | null;
  v_author: string | null;
  v_revision: number;
}

export const SOP_SELECT = "SELECT s.id, s.code, s.version_label, s.document_id, s.version_id, s.title, s.purpose, s.scope_label, s.owner_member_id, s.trigger, s.definition, s.definition_hash, s.validation, s.sla_policy_ref, s.state, s.is_demo, s.created_by, s.created_at, s.updated_at, s.version, v.content_state AS v_state, v.label AS v_label, v.version_no AS v_no, v.effective_from AS v_effective_from, v.author_member_id AS v_author, v.revision AS v_revision FROM sop_definitions s JOIN document_versions v ON v.id = s.version_id";

/** Trạng thái SOP suy từ trục nội dung của phiên bản tài liệu (nguồn chuẩn), để không lệch khi consumer chưa chạy. */
export function sopStateOf(defState: string, vState: string | null | undefined): string {
  switch (vState) {
    case "draft":
    case "rejected":
      return "draft";
    case "in_review":
    case "approved":
      return "in_review";
    case "current":
    case "superseded":
    case "archived":
    case "revoked":
      return vState;
    default:
      return defState;
  }
}

export function sopStateNote(vState: string): string | null {
  if (vState === "approved") return "Đã duyệt, chưa tới ngày hiệu lực";
  if (vState === "rejected") return "Bị từ chối, quay về nháp";
  return null;
}

export interface VisibleSop {
  sop: SopRow;
  doc: DocRow;
  state: string;
}

/** SOP người xem được thấy: tài liệu đọc được (lib/access) + bản nháp/chờ duyệt chỉ cho tác giả/biên tập/duyệt/chủ sở hữu. */
export async function visibleSops(ctx: Ctx, where = "TRUE", params: unknown[] = []): Promise<VisibleSop[]> {
  const rows = await ctx.q<SopRow>(`${SOP_SELECT} WHERE ${where} ORDER BY s.code, v.version_no`, params);
  if (!rows.length) return [];
  const docs = new Map((await visibleDocuments(ctx, { where: "d.id = ANY($1)", params: [[...new Set(rows.map((r) => r.document_id))]] })).map((d) => [d.id, d]));
  const out: VisibleSop[] = [];
  for (const s of rows) {
    const doc = docs.get(s.document_id);
    if (!doc) continue;
    const state = sopStateOf(s.state, s.v_state);
    if (!["current", "superseded", "archived"].includes(state) && !(await canSeeNonCurrent(ctx, doc, s.v_author))) continue;
    out.push({ sop: s, doc, state });
  }
  return out;
}

export async function requireSop(ctx: Ctx, id: string): Promise<VisibleSop> {
  const v = (await visibleSops(ctx, "s.id = $1", [id]))[0];
  if (!v) throw new DomainError("NOT_FOUND");
  return v;
}

/** Vấn đề đồ thị kèm nhãn bước và nhánh dẫn tới (chỉ rõ bước/nhánh, AC23). */
export interface IssueView extends SopIssue {
  step_title: string | null;
  branch_label: string | null;
  via: { step_id: string; step_title: string; branch: string | null; branch_label: string | null }[];
}

export function describeIssues(def: SopDefinition, issues: SopIssue[]): IssueView[] {
  const byId = new Map((def.steps ?? []).map((s) => [s.id, s]));
  const incoming = new Map<string, { step_id: string; step_title: string; branch: string | null; branch_label: string | null }[]>();
  for (const s of def.steps ?? []) {
    const add = (to: string, branch: string | null, label: string | null) => {
      const arr = incoming.get(to) ?? [];
      arr.push({ step_id: s.id, step_title: s.title ?? s.id, branch, branch_label: label });
      incoming.set(to, arr);
    };
    if (s.next) add(s.next, null, null);
    for (const b of s.branches ?? []) add(b.next, b.condition, b.label ?? labelOf(CONDITION_LABEL, b.condition));
    if (s.on_limit) add(s.on_limit, "on_limit", `Quá ${s.max_attempts ?? "?"} lần`);
  }
  return issues.map((i) => {
    const st = i.step_id ? byId.get(i.step_id) : undefined;
    const br = i.branch && st ? st.branches?.find((b) => b.condition === i.branch) : undefined;
    return {
      ...i,
      step_title: st ? st.title ?? st.id : null,
      branch_label: i.branch ? (i.branch === "on_limit" ? "Khi quá giới hạn" : br?.label ?? labelOf(CONDITION_LABEL, i.branch)) : null,
      via: i.step_id ? incoming.get(i.step_id) ?? [] : []
    };
  });
}

export function validateView(def: SopDefinition) {
  const r = validateSopGraph(def);
  return { valid: r.valid, error_count: r.issues.filter((i) => i.severity === "error").length, warning_count: r.issues.filter((i) => i.severity === "warning").length, issues: describeIssues(def, r.issues) };
}

/** Nội dung Markdown tối thiểu của tài liệu SOP sinh từ định nghĩa (bản nháp mới). Không chép dữ liệu khách. */
export function sopMarkdown(title: string, purpose: string, scope: string, def: SopDefinition): string {
  const lines = [`# ${title}`, "", "## §1 Mục đích và phạm vi", `${purpose}. Phạm vi: ${scope}.`, "", "## §2 Trigger và đầu vào", `Trigger: ${def.trigger}. Đầu vào: ${(def.input_required ?? []).join(", ") || "Chưa khai báo"}. SLA tham chiếu: ${def.sla_policy_ref ?? "Chưa gắn policy"} (không ấn định số phút).`, "", "## §3 Các bước"];
  for (const s of def.steps) {
    const nxt = s.terminal ? `Kết thúc: ${labelOf(OUTCOME_LABEL, s.outcome ?? null)}` : s.branches?.length ? s.branches.map((b) => `${b.label ?? labelOf(CONDITION_LABEL, b.condition)} → ${b.next}`).join("; ") : `Tiếp: ${s.next ?? "Chưa có"}`;
    lines.push(`- ${s.title ?? s.id} (${labelOf(ROLE_LABEL, s.role)}). Bằng chứng: ${(s.evidence ?? []).map((e) => labelOf(EVIDENCE_LABEL, e)).join(", ") || "Chưa khai báo"}. ${nxt}.`);
  }
  lines.push("", "## §4 Ranh giới", "Hoàn thành quy trình không tự đổi trạng thái lead, cơ hội hay xác nhận thanh toán.");
  return lines.join("\n");
}

// ------------------------------------------------------------------ thành viên / quyền ngoài request (consumer, webhook)

export async function principalOf(q: Queryable, memberId: string): Promise<(Principal & { active: boolean }) | null> {
  const m = (await q.query<{ id: string; org_unit_id: string | null; status: string; roles: string[] | null }>("SELECT m.id, m.org_unit_id, m.status, ms.roles FROM members m LEFT JOIN memberships ms ON ms.member_id = m.id AND ms.status = 'active' WHERE m.id = $1", [memberId])).rows[0];
  if (!m) return null;
  const orgs = (await q.query<{ id: string; parent_id: string | null }>("SELECT id, parent_id FROM org_units")).rows;
  const ids: string[] = [];
  let cur = m.org_unit_id;
  while (cur && !ids.includes(cur)) {
    ids.push(cur);
    cur = orgs.find((o) => o.id === cur)?.parent_id ?? null;
  }
  return { kind: "member", id: m.id, org_ids: ids, roles: m.roles ?? [], active: m.status === "active" && Boolean(m.roles) };
}

/** Thành viên đọc được tài liệu không (dùng trong transaction/consumer; quyết định qua decide() của lib/access). */
export async function memberCanReadQ(q: Queryable, memberId: string, documentId: string, at: string): Promise<{ ok: boolean; reason: string | null }> {
  const p = await principalOf(q, memberId);
  if (!p || !p.active) return { ok: false, reason: "Thành viên không còn hoạt động" };
  const d = (await q.query<DocRow>(`SELECT ${DOC_COLUMNS} FROM documents d WHERE d.id = $1`, [documentId])).rows[0];
  if (!d) return { ok: false, reason: "Không có tài liệu" };
  const snap = await loadAclSnapshot(q, at);
  const r = decide(snap, p, d, "read");
  return { ok: r.allowed, reason: r.allowed ? null : "Không có quyền đọc tài liệu theo ACL (không tự cấp quyền)" };
}

export function rolePerms(roles: string[]) {
  return permissionsForRoles(roles);
}

// ------------------------------------------------------------------ lượt chạy

export interface RunRow {
  id: string;
  code: string;
  sop_definition_id: string;
  pinned_definition: SopDefinition;
  pinned_definition_hash: string;
  policy_version: string;
  trigger_ref: string;
  idempotency_key: string;
  state: string;
  current_step_id: string | null;
  outcome: string | null;
  owner_member_id: string | null;
  inputs: Record<string, unknown>;
  attempts: Record<string, number>;
  is_demo: boolean;
  started_by: string;
  started_at: string;
  completed_at: string | null;
  cancel_reason: string | null;
  revision: number;
}

export interface StepExecRow {
  id: string;
  run_id: string;
  step_id: string;
  attempt: number;
  role_ref: string;
  owner_member_id: string | null;
  state: string;
  checklist: Record<string, boolean>;
  checklist_saved_at: string | null;
  evidence: Record<string, string>;
  branch_taken: string | null;
  result: string | null;
  external_ref: string;
  external_state: string;
  external_id: string | null;
  revision: number;
  started_at: string | null;
  completed_at: string | null;
  completed_by: string | null;
}

export const RUN_COLUMNS = "r.id, r.code, r.sop_definition_id, r.pinned_definition, r.pinned_definition_hash, r.policy_version, r.trigger_ref, r.idempotency_key, r.state, r.current_step_id, r.outcome, r.owner_member_id, r.inputs, r.attempts, r.is_demo, r.started_by, r.started_at, r.completed_at, r.cancel_reason, r.revision";
export const SE_COLUMNS = "id, run_id, step_id, attempt, role_ref, owner_member_id, state, checklist, checklist_saved_at, evidence, branch_taken, result, external_ref, external_state, external_id, revision, started_at, completed_at, completed_by";

export interface RunCtx {
  run: RunRow;
  sop: SopRow;
  doc: DocRow;
}

/** Lượt chạy người xem được thấy: đọc được tài liệu SOP + (người phụ trách/bước, chủ/phó quy trình, có quyền biên soạn/duyệt/quản lý tài liệu, hoặc audit.read). */
export async function visibleRuns(ctx: Ctx, where = "TRUE", params: unknown[] = []): Promise<RunCtx[]> {
  const runs = await ctx.q<RunRow>(`SELECT ${RUN_COLUMNS} FROM process_runs r WHERE ${where} ORDER BY r.started_at DESC, r.code DESC`, params);
  if (!runs.length) return [];
  const sops = new Map((await ctx.q<SopRow>(`${SOP_SELECT} WHERE s.id = ANY($1)`, [[...new Set(runs.map((r) => r.sop_definition_id))]])).map((s) => [s.id, s]));
  const docs = new Map((await visibleDocuments(ctx, { where: "d.id = ANY($1)", params: [[...new Set([...sops.values()].map((s) => s.document_id))]] })).map((d) => [d.id, d]));
  const stepOwners = await ctx.q<{ run_id: string }>("SELECT DISTINCT run_id FROM step_executions WHERE owner_member_id = $1 AND run_id = ANY($2)", [ctx.member.id, runs.map((r) => r.id)]);
  const mineByStep = new Set(stepOwners.map((r) => r.run_id));
  const out: RunCtx[] = [];
  const actionsCache = new Map<string, boolean>();
  for (const run of runs) {
    const sop = sops.get(run.sop_definition_id);
    const doc = sop ? docs.get(sop.document_id) : undefined;
    if (!sop || !doc) continue;
    let ok = run.owner_member_id === ctx.member.id || mineByStep.has(run.id) || doc.owner_member_id === ctx.member.id || doc.deputy_member_id === ctx.member.id || ctx.has("audit.read");
    if (!ok) {
      if (!actionsCache.has(doc.id)) {
        const a = await allowedActions(ctx, doc);
        actionsCache.set(doc.id, a.edit || a.review || a.manage);
      }
      ok = actionsCache.get(doc.id)!;
    }
    if (ok) out.push({ run, sop, doc });
  }
  return out;
}

export async function requireRun(ctx: Ctx, id: string): Promise<RunCtx> {
  const r = (await visibleRuns(ctx, "r.id = $1 OR r.code = $1", [id]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  return r;
}

/** Người thực hiện được lệnh trên bước: người phụ trách bước, người phụ trách lượt chạy, chủ/phó quy trình. */
export function canActOnStep(ctx: Ctx, rc: RunCtx, se: StepExecRow | null): boolean {
  const me = ctx.member.id;
  return se?.owner_member_id === me || rc.run.owner_member_id === me || rc.doc.owner_member_id === me || rc.doc.deputy_member_id === me || rc.sop.owner_member_id === me;
}

export function stepOf(def: SopDefinition, id: string | null | undefined): SopStep | null {
  if (!id) return null;
  return def.steps.find((s) => s.id === id) ?? null;
}

/** Người phụ trách theo vai trò: người nhận việc lấy từ đầu vào, trưởng nhóm lấy chủ quy trình, còn lại người phụ trách lượt chạy. */
export function ownerForRole(role: string, run: Pick<RunRow, "owner_member_id" | "inputs">, sopOwner: string | null): string | null {
  if (role === "receiving_owner") return (run.inputs?.receiving_owner_id as string | undefined) ?? run.owner_member_id ?? sopOwner;
  if (role === "sales_lead" || role === "hr_lead") return sopOwner;
  return run.owner_member_id ?? sopOwner;
}

/**
 * Vào bước `target` với bộ đếm lần (attempts). Giới hạn vòng lặp theo đúng ngữ nghĩa dryRunSop: lần vào thứ n mà n ≥ max_attempts
 * thì chuyển sang on_limit (không thực hiện bước đó nữa).
 */
export function routeInto(def: SopDefinition, target: string, attempts: Record<string, number>): { step: SopStep; attempt: number; limited_from: string | null } {
  let cur = target;
  let limitedFrom: string | null = null;
  for (let guard = 0; guard < 25; guard++) {
    const s = stepOf(def, cur);
    if (!s) throw new DomainError("SOP_GRAPH_INVALID", `Bước "${cur}" không có trong định nghĩa đã ghim`);
    const n = (attempts[cur] ?? 0) + 1;
    if (s.max_attempts && n >= s.max_attempts && s.on_limit) {
      attempts[cur] = n;
      limitedFrom = cur;
      cur = s.on_limit;
      continue;
    }
    attempts[cur] = n;
    return { step: s, attempt: n, limited_from: limitedFrom };
  }
  throw new DomainError("SOP_GRAPH_INVALID", "Vòng lặp không có lối thoát");
}

export function runStateForStep(step: SopStep): "running" | "waiting" {
  return step.wait_for || step.role === "receiving_owner" ? "waiting" : "running";
}

export async function insertStepExecution(q: Queryable, a: { tenantId: string; run: Pick<RunRow, "id" | "code" | "owner_member_id" | "inputs">; step: SopStep; attempt: number; sopOwner: string | null; at: string; state?: "active" | "waiting" }): Promise<StepExecRow> {
  const id = newId("se");
  const owner = ownerForRole(a.step.role, a.run, a.sopOwner);
  const externalRef = `${a.run.code}:${a.step.id}:${a.attempt}`;
  const r = await q.query<StepExecRow>(
    `INSERT INTO step_executions (id, tenant_id, run_id, step_id, attempt, role_ref, owner_member_id, state, checklist, evidence, external_ref, external_state, revision, started_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'{}','{}',$9,'not_requested',1,$10) RETURNING ${SE_COLUMNS}`,
    [id, a.tenantId, a.run.id, a.step.id, a.attempt, a.step.role, owner, a.state ?? "active", externalRef, a.at]
  );
  return r.rows[0];
}

export function policyVersionOf(def: SopDefinition, at: string, tz: string): string {
  const base = (def.sla_policy_ref ?? "policy").replace(/\.current-at-run-start$/, "");
  return `${base}@${localParts(at, tz).date}`;
}

/**
 * Tạo lượt chạy GHIM định nghĩa hiện hành (AC24): pinned_definition + hash + policy_version lúc bắt đầu. Idempotent theo idempotency_key
 * (UNIQUE ở DB): trùng → trả lượt chạy đã có. Chạy trong transaction (q); ghi audit + outbox ProcessRunStarted cùng transaction.
 */
export async function createRun(q: Queryable, a: { tenantId: string; tz: string; sop: Pick<SopRow, "id" | "code" | "version_label" | "definition" | "definition_hash" | "owner_member_id" | "document_id">; triggerRef: string; idempotencyKey: string; ownerId: string | null; inputs: Record<string, unknown>; startedBy: string; actorName: string | null; at: string; correlationId: string; note?: string | null }): Promise<{ run: RunRow; created: boolean }> {
  const existing = (await q.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM process_runs r WHERE r.idempotency_key = $1`, [a.idempotencyKey])).rows[0];
  if (existing) return { run: existing, created: false };
  const code = await nextCode(q, a.tenantId, "RUN");
  const id = newId("run");
  const def = a.sop.definition;
  const start = startStep(def);
  if (!start) throw new DomainError("SOP_GRAPH_INVALID", "SOP chưa có điểm bắt đầu");
  const attempts: Record<string, number> = {};
  const runBase = { id, code, owner_member_id: a.ownerId, inputs: a.inputs };
  const routed = routeInto(def, start, attempts);
  const state = runStateForStep(routed.step);
  const ins = await q.query<RunRow>(
    `INSERT INTO process_runs (id, tenant_id, code, sop_definition_id, pinned_definition, pinned_definition_hash, policy_version, trigger_ref, idempotency_key, state, current_step_id, owner_member_id, inputs, attempts, is_demo, started_by, started_at, revision)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,true,$15,$16,1) ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id`,
    [id, a.tenantId, code, a.sop.id, JSON.stringify(def), a.sop.definition_hash, policyVersionOf(def, a.at, a.tz), a.triggerRef, a.idempotencyKey, state, routed.step.id, a.ownerId, JSON.stringify(a.inputs), JSON.stringify(attempts), a.startedBy, a.at]
  );
  if (!ins.rows.length) {
    const dup = (await q.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM process_runs r WHERE r.idempotency_key = $1`, [a.idempotencyKey])).rows[0];
    return { run: dup, created: false };
  }
  await insertStepExecution(q, { tenantId: a.tenantId, run: runBase, step: routed.step, attempt: routed.attempt, sopOwner: a.sop.owner_member_id, at: a.at, state: state === "waiting" ? "waiting" : "active" });
  await writeAudit(q, { tenant_id: a.tenantId, actor_id: a.startedBy, actor_name: a.actorName, actor_type: a.startedBy.startsWith("system") ? "system" : "user", action: "run.started", object_type: "process_run", object_id: id, summary: `${code} bắt đầu theo ${a.sop.code}/${a.sop.version_label} (ghim định nghĩa)`, reason: a.note ?? null, after: { sop_definition_id: a.sop.id, pinned_definition_hash: a.sop.definition_hash, trigger_ref: a.triggerRef }, trace_id: a.correlationId, at: a.at });
  await writeOutbox(q, { tenant_id: a.tenantId, aggregate_type: "process_run", aggregate_id: id, aggregate_version: 1, type: "ProcessRunStarted", payload: { run_id: id, code, sop_definition_id: a.sop.id, pinned_definition_hash: a.sop.definition_hash, trigger_ref: a.triggerRef }, correlation_id: a.correlationId, actor_ref: a.startedBy, at: a.at });
  const run = (await q.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM process_runs r WHERE r.id = $1`, [id])).rows[0];
  return { run, created: true };
}

export function assertRunTransition(from: string, to: string) {
  if (from === to) return;
  assertTransition("run", from, to);
}

/** Thứ tự trạng thái việc bên ngoài: sự kiện đến muộn không kéo lùi trạng thái (accepted sau completed bị bỏ qua). */
export const EXTERNAL_RANK: Record<string, number> = { not_connected: 0, not_requested: 0, pending: 1, unknown: 1, accepted: 2, completed: 3 };

export function isoOrNull(v: unknown): string | null {
  return iso(v);
}

// ------------------------------------------------------------------ hiển thị bước

export interface StepView {
  id: string;
  ordinal: number;
  title: string;
  role: string;
  role_label: string;
  next: string | null;
  next_title: string | null;
  branches: { condition: string; label: string; next: string; next_title: string | null; is_default: boolean }[];
  terminal: boolean;
  outcome: string | null;
  outcome_label: string | null;
  wait_for: string | null;
  wait_label: string | null;
  max_attempts: number | null;
  on_limit: string | null;
  on_limit_title: string | null;
  evidence: { key: string; label: string; type: string | null }[];
  checklist: { key: string; label: string; required: boolean }[];
  output_schema: Record<string, string>;
  sla: ReturnType<typeof slaLabel> | null;
  external_action: string | null;
  alert_on_overdue: string | null;
}

export function stepViews(def: SopDefinition): StepView[] {
  const title = (id: string | null | undefined) => (id ? stepOf(def, id)?.title ?? id : null);
  return (def.steps ?? []).map((s, i) => {
    const raw = s as SopStep & { alert_on_overdue?: string };
    return {
      id: s.id,
      ordinal: i + 1,
      title: s.title ?? s.id,
      role: s.role,
      role_label: labelOf(ROLE_LABEL, s.role),
      next: s.next ?? null,
      next_title: title(s.next),
      branches: (s.branches ?? []).map((b) => ({ condition: b.condition, label: b.label ?? labelOf(CONDITION_LABEL, b.condition), next: b.next, next_title: title(b.next), is_default: isOtherwise(b.condition) })),
      terminal: Boolean(s.terminal),
      outcome: s.outcome ?? null,
      outcome_label: s.outcome ? labelOf(OUTCOME_LABEL, s.outcome) : null,
      wait_for: s.wait_for ?? null,
      wait_label: s.wait_for ? labelOf(WAIT_LABEL, s.wait_for) : null,
      max_attempts: s.max_attempts ?? null,
      on_limit: s.on_limit ?? null,
      on_limit_title: title(s.on_limit),
      evidence: (s.evidence ?? []).map((k) => ({ key: k, label: labelOf(EVIDENCE_LABEL, k), type: s.output_schema?.[k] ?? null })),
      checklist: (s.checklist ?? []).map((c) => ({ key: c.key, label: c.label, required: Boolean(c.required) })),
      output_schema: s.output_schema ?? {},
      sla: s.sla_ref ? slaLabel(s.sla_ref) : null,
      external_action: s.external_action ?? null,
      alert_on_overdue: raw.alert_on_overdue ?? null
    };
  });
}

/** Kiểu giá trị bằng chứng theo output_schema: "date" phải là ngày hợp lệ, còn lại là chuỗi không rỗng. */
export function checkEvidenceValue(step: SopStep, key: string, value: string): string | null {
  const t = step.output_schema?.[key];
  const v = value.trim();
  if (!v) return "Giá trị bằng chứng không được để trống";
  if (t === "date" && !/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(v)) return "Hạn phải là ngày dạng YYYY-MM-DD";
  if (t === "date" && Number.isNaN(Date.parse(v))) return "Ngày không hợp lệ";
  return null;
}

/** Hệ nguồn của bằng chứng (để ghi nhãn "chưa xác minh với hệ nguồn" khi kết nối chưa có). */
export function evidenceSource(key: string): string {
  if (key.startsWith("crm_")) return "crm";
  if (key.startsWith("workspace_") || key === "ack_ref") return "workspace";
  if (key === "reading_ack_ref") return "app06";
  if (key.endsWith("_ref")) return "external";
  return "app06";
}

/**
 * Ghép nối cho G2 (xem docs/notes/g4.md "Cần ghép"): khi tạo phiên bản nháp mới của tài liệu type "sop", gọi trong CÙNG transaction
 * để có định nghĩa nháp sao chép từ định nghĩa mới nhất của tài liệu (bản hiện hành ưu tiên). Idempotent theo version_id.
 * Trả null nếu tài liệu chưa có định nghĩa SOP nào (không tự bịa định nghĩa).
 */
export async function cloneSopDraftForVersion(q: Queryable, a: { tenantId: string; documentId: string; versionId: string; versionLabel: string; actor: string; at: string }): Promise<{ id: string; created: boolean } | null> {
  const existing = (await q.query<{ id: string }>("SELECT id FROM sop_definitions WHERE version_id = $1", [a.versionId])).rows[0];
  if (existing) return { id: existing.id, created: false };
  const base = (await q.query<SopRow>(`${SOP_SELECT} WHERE s.document_id = $1 ORDER BY (v.content_state = 'current') DESC, v.version_no DESC LIMIT 1`, [a.documentId])).rows[0];
  if (!base) return null;
  const id = newId("sop");
  const r = await q.query<{ id: string }>(
    `INSERT INTO sop_definitions (id, tenant_id, code, version_label, document_id, version_id, title, purpose, scope_label, owner_member_id, trigger, definition, definition_hash, validation, sla_policy_ref, state, is_demo, created_by, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'draft',$16,$17,$18,$18,1) ON CONFLICT (tenant_id, code, version_label) DO NOTHING RETURNING id`,
    [id, a.tenantId, base.code, a.versionLabel, a.documentId, a.versionId, base.title, base.purpose, base.scope_label, base.owner_member_id, base.trigger, JSON.stringify(base.definition), base.definition_hash, JSON.stringify(validateSopGraph(base.definition)), base.sla_policy_ref, base.is_demo, a.actor, a.at]
  );
  return r.rows[0] ? { id, created: true } : null;
}
