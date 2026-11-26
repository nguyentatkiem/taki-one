/**
 * S10 Hộp phê duyệt và uỷ quyền. Một hộp chung cho mọi loại approval; quyết định đi qua decideApproval
 * (một quyết định/yêu cầu, T064; người gửi không tự duyệt, T063; hash lệch hoặc hết hạn → APPROVAL_STALE, T068;
 * uỷ quyền kiểm tra lại tại thời điểm quyết định, T008). Loại chưa có module đăng ký handler → CAPABILITY_UNAVAILABLE.
 * Người dùng chỉ thấy yêu cầu được giao trực tiếp, đúng vai trò và đúng phạm vi, theo uỷ quyền còn hiệu lực, do mình gửi hoặc mình đã quyết định.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, ROLES, permissionsForRoles, type Permission } from "@taki/contracts";
import { newId } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { money, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { approvalHandler, canDecide, decideApproval, loadApproval, type ApprovalRow } from "../../lib/approvals";
import { actorLabel, dateStr, GROUP_LABEL, iso, kindMeta, KIND_META, maskValue, userNames, type KindGroup } from "./g2-common";
import { PROFILE_FIELD_LABEL } from "./g2-portal";

interface ListRow extends ApprovalRow {
  decided_by: string | null;
  decision: string | null;
  decision_reason: string | null;
  decided_at: string | null;
  delegated_from: string | null;
}

interface DelegationRow { id: string; delegator_id: string; delegate_id: string; kinds: string[]; valid_from: string; valid_to: string; reason: string; status: string; created_at: string }

async function loadEntityApprovals(ctx: Ctx, ids?: string[]): Promise<ListRow[]> {
  const e = ctx.requireEntity();
  const params: unknown[] = [e.id];
  let extra = "";
  if (ids) {
    params.push(ids);
    extra = ` AND a.id = ANY($${params.length})`;
  }
  return ctx.q<ListRow>(
    `SELECT a.id, a.legal_entity_id, a.kind, a.subject_type, a.subject_id, a.subject_version, a.subject_hash, a.beneficiary_hash, a.totals_hash, a.title, a.summary,
            a.requested_by, a.requested_for_employment_id, a.assignee_role, a.assignee_id, a.stage, a.state, a.due_at, a.expires_at, a.created_at, a.version,
            d.decided_by, d.decision, d.reason AS decision_reason, d.decided_at, d.delegated_from
       FROM approval_requests a LEFT JOIN approval_decisions d ON d.request_id = a.id
      WHERE (a.legal_entity_id = $1 OR a.legal_entity_id IS NULL)${extra}
      ORDER BY a.created_at DESC, a.id`,
    params
  );
}

async function myDelegations(ctx: Ctx): Promise<DelegationRow[]> {
  return ctx.q<DelegationRow>("SELECT id, delegator_id, delegate_id, kinds, valid_from, valid_to, reason, status, created_at FROM delegations WHERE delegate_id = $1 OR delegator_id = $1 ORDER BY valid_from DESC", [ctx.user.id]);
}

function delegationActive(d: DelegationRow, nowMs: number): boolean {
  return d.status === "active" && Date.parse(iso(d.valid_from)!) <= nowMs && Date.parse(iso(d.valid_to)!) > nowMs;
}

function delegationState(d: DelegationRow, nowMs: number): "active" | "scheduled" | "expired" | "revoked" {
  if (d.status === "revoked") return "revoked";
  if (d.status === "expired" || Date.parse(iso(d.valid_to)!) <= nowMs) return "expired";
  if (Date.parse(iso(d.valid_from)!) > nowMs) return "scheduled";
  return "active";
}

type Via = "direct" | "role" | "delegation" | null;

/** Yêu cầu đang chờ mà người dùng được thấy trong pháp nhân của ctx (cùng bộ lọc với tab "chờ tôi" của hộp phê duyệt). Dùng cho cầu nối TAKI ONE (/api/taki/v1/approvals). */
export async function visiblePendingApprovals(ctx: Ctx): Promise<ApprovalRow[]> {
  if (!ctx.has("approval.read")) return [];
  const vis = await ctx.visibleEmploymentIds();
  const dels = await myDelegations(ctx);
  const nowMs = ctx.now().getTime();
  return (await loadEntityApprovals(ctx)).filter((a) => a.state === "pending" && relation(ctx, a, dels, vis, nowMs).via !== null);
}

/** Quan hệ của người dùng với approval: giao trực tiếp, đúng vai trò (và đúng phạm vi), hoặc theo uỷ quyền (any = kể cả uỷ quyền đã hết hạn). */
function relation(ctx: Ctx, a: ApprovalRow, dels: DelegationRow[], vis: string[] | null, nowMs: number, any = false): { via: Via; delegated_from: string | null } {
  if (a.assignee_id && a.assignee_id === ctx.user.id) return { via: "direct", delegated_from: null };
  if (a.assignee_role && ctx.roles.includes(a.assignee_role)) {
    const inScope = !a.requested_for_employment_id || !vis || vis.includes(a.requested_for_employment_id);
    if (inScope) return { via: "role", delegated_from: null };
  }
  if (a.assignee_id) {
    const d = dels.find((x) => x.delegate_id === ctx.user.id && x.delegator_id === a.assignee_id && x.kinds.includes(a.kind) && (any || delegationActive(x, nowMs)));
    if (d) return { via: "delegation", delegated_from: d.delegator_id };
  }
  return { via: null, delegated_from: null };
}

interface Evaluated {
  row: ListRow;
  via: Via;
  delegated_from: string | null;
  can_decide: boolean;
  block_reason: string | null;
  stale: boolean;
  self_request: boolean;
}

/** Đánh giá khả năng quyết định từng approval đang chờ (cùng logic canDecide + handler + hash hiện tại). Gọi visibleEmploymentIds trước khi mở tx. */
async function evaluatePending(ctx: Ctx, rows: ListRow[], dels: DelegationRow[]): Promise<Evaluated[]> {
  const vis = await ctx.visibleEmploymentIds();
  const nowMs = ctx.now().getTime();
  return ctx.tx(async (q) => {
    const out: Evaluated[] = [];
    for (const row of rows) {
      const rel = relation(ctx, row, dels, vis, nowMs);
      const selfReq = row.requested_by === ctx.user.id || (Boolean(row.requested_for_employment_id) && row.requested_for_employment_id === ctx.scope.employment_id);
      let can = false;
      let reason: string | null = null;
      let stale = false;
      const h = approvalHandler(row.kind);
      if (row.state !== "pending") reason = "Yêu cầu không còn ở trạng thái chờ duyệt";
      else if (row.expires_at && Date.parse(iso(row.expires_at)!) <= nowMs) {
        stale = true;
        reason = "Yêu cầu duyệt đã hết hạn; cần gửi duyệt lại";
      } else {
        const who = await canDecide(ctx, q, row);
        if (!who.ok) reason = who.reason;
        else if (!h) reason = `Loại "${kindMeta(row.kind).label}" chưa có module xử lý quyết định (chưa hỗ trợ)`;
        else if (!ctx.has("approval.decide")) reason = "Bạn không có quyền quyết định phê duyệt";
        else {
          if (h.currentHash) {
            const cur = await h.currentHash(ctx, q, row);
            if (cur !== null && cur !== row.subject_hash) {
              stale = true;
              reason = "Dữ liệu đã thay đổi sau khi gửi duyệt; cần gửi duyệt lại";
            }
          }
          can = !stale;
        }
      }
      out.push({ row, via: rel.via, delegated_from: rel.delegated_from, can_decide: can, block_reason: can ? null : reason, stale, self_request: selfReq });
    }
    return out;
  });
}

async function employeeBriefs(ctx: Ctx, ids: (string | null)[]): Promise<Map<string, { employment_id: string; employee_code: string; full_name: string }>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map();
  const rows = await ctx.q<any>("SELECT em.id AS employment_id, em.employee_code, p.full_name FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = ANY($1) AND em.legal_entity_id = $2", [list, ctx.requireEntity().id]);
  return new Map(rows.map((r) => [r.employment_id, r]));
}

function serialize(a: ListRow, names: Map<string, string>, emps: Map<string, { employment_id: string; employee_code: string; full_name: string }>, nowMs: number) {
  const meta = kindMeta(a.kind);
  const due = iso(a.due_at);
  return {
    id: a.id,
    kind: a.kind,
    kind_label: meta.label,
    group: meta.group,
    group_label: GROUP_LABEL[meta.group],
    title: a.title,
    summary: a.summary,
    state: a.state,
    stage: a.stage,
    subject_type: a.subject_type,
    subject_id: a.subject_id,
    subject_version: Number(a.subject_version),
    subject_hash: a.subject_hash,
    requested_by: { id: a.requested_by, name: actorLabel(a.requested_by, names) },
    requested_for: a.requested_for_employment_id ? emps.get(a.requested_for_employment_id) ?? { employment_id: a.requested_for_employment_id, employee_code: null, full_name: null } : null,
    assignee: { role: a.assignee_role, role_label: a.assignee_role ? ROLES[a.assignee_role]?.label ?? a.assignee_role : null, id: a.assignee_id, name: actorLabel(a.assignee_id, names) },
    due_at: due,
    expires_at: iso(a.expires_at),
    overdue: Boolean(due && a.state === "pending" && Date.parse(due) < nowMs),
    created_at: iso(a.created_at),
    version: Number(a.version),
    decision: a.decided_by ? { decided_by: { id: a.decided_by, name: actorLabel(a.decided_by, names) }, decision: a.decision, reason: a.decision_reason, decided_at: iso(a.decided_at), delegated_from: a.delegated_from ? { id: a.delegated_from, name: actorLabel(a.delegated_from, names) } : null } : null
  };
}

/** Chi tiết đối tượng cần duyệt (trước/sau, bằng chứng, blocker) theo loại; trường nhạy cảm che ở server. */
async function subjectDetail(ctx: Ctx, a: ListRow, redacted: Set<string>): Promise<{ before: Record<string, unknown> | null; after: Record<string, unknown> | null; facts: { label: string; value: string | null }[]; evidence: string[]; blockers: string[]; warnings: string[] }> {
  const facts: { label: string; value: string | null }[] = [];
  const evidence: string[] = [];
  const blockers: string[] = [];
  const warnings: string[] = [];
  let before: Record<string, unknown> | null = null;
  let after: Record<string, unknown> | null = null;
  const fmtD = (d: unknown) => (d ? String(dateStr(d)).split("-").reverse().join("/") : null);
  switch (a.subject_type) {
    case "profile_change_request": {
      const r = (await ctx.q<any>("SELECT * FROM profile_change_requests WHERE id = $1", [a.subject_id]))[0];
      if (!r) break;
      const pii = ctx.canSeeField("pii") || r.field === "preferred_name";
      if (!pii) redacted.add("new_value");
      before = { field: PROFILE_FIELD_LABEL[r.field as keyof typeof PROFILE_FIELD_LABEL] ?? r.field, value: r.old_value_masked };
      after = { field: PROFILE_FIELD_LABEL[r.field as keyof typeof PROFILE_FIELD_LABEL] ?? r.field, value: pii ? r.new_value : r.new_value_masked };
      facts.push({ label: "Lý do", value: r.reason }, { label: "Phiên bản hồ sơ khi gửi", value: `v${r.person_version}` }, { label: "Trạng thái yêu cầu", value: r.status });
      evidence.push("Nhân viên tự gửi qua cổng nhân viên (đã đăng nhập)");
      break;
    }
    case "beneficiary_change_request": {
      const r = (await ctx.q<any>("SELECT * FROM beneficiary_change_requests WHERE id = $1", [a.subject_id]))[0];
      if (!r) break;
      const prev = r.previous_version_id ? (await ctx.q<any>("SELECT bank_name, account_last4 FROM beneficiary_versions WHERE id = $1", [r.previous_version_id]))[0] : null;
      const bank = ctx.canSeeField("bank");
      if (!bank) redacted.add("account_last4");
      before = prev ? { bank_name: prev.bank_name, account_last4: bank ? prev.account_last4 : null } : null;
      after = { bank_name: r.bank_name, account_last4: bank ? r.account_last4 : null, holder_name_masked: r.holder_name_masked };
      facts.push({ label: "Lý do", value: r.reason }, { label: "Nhân viên đã xác thực lại lúc", value: iso(r.step_up_verified_at) }, { label: "Trạng thái", value: r.status });
      evidence.push("Hệ thống chỉ lưu token và 4 số cuối; xác minh độc lập với chủ tài khoản trước khi duyệt (P06)");
      warnings.push("Duyệt cần xác thực lại (MFA). Approval bảng lương gắn mã người nhận cũ sẽ không còn khớp sau khi áp dụng.");
      break;
    }
    case "clock_explanation": {
      const r = (await ctx.q<any>("SELECT x.*, p.geofence_result, p.accuracy_m::text AS accuracy_m, p.distance_m::text AS distance_m, p.radius_m, p.review_reasons, ae.occurred_at, ae.direction FROM clock_explanations x LEFT JOIN clock_event_proofs p ON p.event_id = x.event_id LEFT JOIN attendance_events ae ON ae.id = x.event_id WHERE x.id = $1", [a.subject_id]))[0];
      if (!r) break;
      after = { kind: r.kind, reason: r.reason, proposed_time: iso(r.proposed_time) };
      facts.push({ label: "Ngày công", value: fmtD(r.business_date) }, { label: "Lần chấm", value: r.occurred_at ? `${r.direction === "in" ? "Vào" : r.direction === "out" ? "Ra" : "Không rõ hướng"} ${iso(r.occurred_at)}` : null }, { label: "Kết quả vùng (server tính)", value: r.geofence_result ?? null }, { label: "Sai số GPS", value: r.accuracy_m ? `${r.accuracy_m} m` : null }, { label: "Khoảng cách ước tính", value: r.distance_m ? `${r.distance_m} m / bán kính ${r.radius_m} m` : null });
      for (const x of r.review_reasons ?? []) evidence.push(x);
      evidence.push("Sai số GPS hoặc mất mạng chỉ là lý do cần xác minh, không phải bằng chứng gian lận");
      if ((r.injection_flags ?? []).length) warnings.push("Nội dung giải trình có câu giống chỉ dẫn cho hệ thống; chỉ xem như dữ liệu");
      break;
    }
    case "leave_request": {
      const r = (await ctx.q<any>("SELECT lr.*, lt.name, lt.privacy_level FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.id = $1", [a.subject_id]))[0];
      if (!r) break;
      after = { leave_type: r.name, start_at: iso(r.start_at), end_at: iso(r.end_at), minutes: Number(r.minutes) };
      facts.push({ label: "Loại nghỉ", value: r.name }, { label: "Thời lượng", value: `${Number(r.minutes)} phút` }, { label: "Lý do", value: r.privacy_level === "sensitive" ? "Riêng tư (chỉ người có quyền xem)" : r.reason_private ?? null });
      break;
    }
    case "time_correction": {
      const r = (await ctx.q<any>("SELECT tc.*, te.category, te.detail FROM time_corrections tc LEFT JOIN time_exceptions te ON te.id = tc.exception_id WHERE tc.id = $1", [a.subject_id]))[0];
      if (!r) break;
      before = { exception: r.category ?? null, detail: r.detail ?? null };
      after = { proposed_start: iso(r.proposed_start), proposed_end: iso(r.proposed_end), impact_minutes: Number(r.impact_minutes) };
      facts.push({ label: "Ngày công", value: fmtD(r.business_date) }, { label: "Lý do", value: r.reason }, { label: "Ảnh hưởng", value: `${Number(r.impact_minutes)} phút` });
      evidence.push("Log gốc giữ nguyên; duyệt tạo sự kiện sửa công mới");
      break;
    }
    case "overtime_request": {
      const r = (await ctx.q<any>("SELECT * FROM overtime_requests WHERE id = $1", [a.subject_id]))[0];
      if (!r) break;
      after = { business_date: dateStr(r.business_date), requested_start: iso(r.requested_start), requested_end: iso(r.requested_end), requested_minutes: Number(r.requested_minutes), consent: r.consent };
      facts.push({ label: "Lý do", value: r.reason }, { label: "Đồng ý của người lao động", value: r.consent });
      break;
    }
    case "compensation_revision": {
      const r = (await ctx.q<any>("SELECT * FROM compensation_revisions WHERE id = $1", [a.subject_id]))[0];
      if (!r) break;
      const cur = (await ctx.q<any>("SELECT base_amount, valid_from FROM compensation_revisions WHERE employment_id = $1 AND status = 'active' AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2) ORDER BY valid_from DESC LIMIT 1", [r.employment_id, ctx.today()]))[0];
      const comp = ctx.canSeeField("comp");
      if (!comp) redacted.add("base_amount");
      before = { base_amount: comp ? money(cur?.base_amount) : null, valid_from: dateStr(cur?.valid_from) };
      after = { base_amount: comp ? money(r.base_amount) : null, valid_from: dateStr(r.valid_from) };
      facts.push({ label: "Phạm vi áp dụng", value: `Từ ${fmtD(r.valid_from)}${r.valid_to ? ` đến ${fmtD(r.valid_to)}` : ", không thời hạn"}` }, { label: "Lý do đề xuất", value: r.reason });
      if (r.employment_id === ctx.scope.employment_id) warnings.push("Đây là thay đổi lương của chính bạn; bạn không thể tự duyệt");
      break;
    }
    case "payroll_run": {
      const r = (await ctx.q<any>("SELECT id, title, period, status, version, totals, population, run_hash FROM payroll_runs WHERE id = $1 AND legal_entity_id = $2", [a.subject_id, ctx.requireEntity().id]))[0];
      if (!r) break;
      const agg = ctx.has("payroll.read") || ctx.has("overview.payroll_aggregate");
      if (!agg) redacted.add("totals");
      after = { title: r.title, period: r.period, status: r.status, population: Array.isArray(r.population) ? r.population.length : null, gross: agg ? money(r.totals?.gross) : null, net: agg ? money(r.totals?.net) : null };
      facts.push({ label: "Mã băm bảng lương hiện tại", value: r.run_hash }, { label: "Phiên bản", value: `v${r.version}` });
      if (r.run_hash && r.run_hash !== a.subject_hash) warnings.push("Bảng lương đã tính lại sau khi gửi duyệt; approval này không còn khớp");
      const issues = await ctx.q<any>("SELECT severity, code, message FROM payroll_issues WHERE run_id = $1 AND status = 'open' ORDER BY severity, code LIMIT 20", [r.id]);
      for (const i of issues) (i.severity === "blocker" ? blockers : warnings).push(`${i.code}: ${i.message}`);
      break;
    }
    default:
      facts.push({ label: "Đối tượng", value: `${a.subject_type} ${a.subject_id}` });
  }
  return { before, after, facts, evidence, blockers, warnings };
}

const DecisionBody = z.strictObject({
  decision: z.enum(["approved", "rejected", "changes_requested"]),
  reason: z.string().trim().max(1000).optional().nullable(),
  expected_subject_hash: z.string().trim().max(200).optional().nullable()
});

async function decideOne(ctx: Ctx, id: string, body: z.infer<typeof DecisionBody>, dels: DelegationRow[]) {
  const e = ctx.requireEntity();
  const vis = await ctx.visibleEmploymentIds();
  const nowMs = ctx.now().getTime();
  const decision = body.decision === "changes_requested" ? "rejected" : body.decision;
  const reason = body.decision === "changes_requested" ? `Yêu cầu sửa: ${body.reason ?? ""}`.trim() : body.reason ?? null;
  if (decision === "rejected" && (!body.reason || body.reason.trim().length < 5)) throw new DomainError("VALIDATION_FAILED", body.decision === "changes_requested" ? "Yêu cầu sửa cần ghi rõ nội dung" : "Từ chối cần ghi lý do", { fieldErrors: { reason: "Tối thiểu 5 ký tự" } });
  return ctx.tx(async (q: Queryable) => {
    const a = await loadApproval(q, id);
    if (!a || (a.legal_entity_id && a.legal_entity_id !== e.id)) throw new DomainError("NOT_FOUND");
    const rel = relation(ctx, a, dels, vis, nowMs, true);
    const related = rel.via !== null || a.requested_by === ctx.user.id;
    if (!related) throw new DomainError("NOT_FOUND");
    if (a.state === "pending") {
      if (a.expires_at && Date.parse(iso(a.expires_at)!) <= nowMs) throw new DomainError("APPROVAL_STALE", "Yêu cầu duyệt đã hết hạn");
      const who = await canDecide(ctx, q, a);
      if (!who.ok) throw new DomainError(who.reason?.includes("tự duyệt") ? "SEGREGATION_VIOLATION" : "SCOPE_DENIED", who.reason ?? undefined, { context: { approval_id: a.id } });
    }
    return decideApproval(ctx, q, id, { decision, reason, expected_subject_hash: body.expected_subject_hash ?? null });
  });
}

async function auditDenied(ctx: Ctx, id: string, err: unknown) {
  if (err instanceof DomainError && (err.code === "SEGREGATION_VIOLATION" || err.code === "SCOPE_DENIED")) {
    await ctx.tx((q) => ctx.audit(q, { action: "approval.denied", object_type: "approval_request", object_id: id, summary: err.message, outcome: "denied" }));
  }
}

function delegatableKinds(ctx: Ctx): string[] {
  return Object.keys(KIND_META).filter((k) => {
    const p = approvalHandler(k)?.permission ?? KIND_META[k].permission;
    return ctx.has(p);
  });
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  /** Hộp phê duyệt: tab chờ tôi / tôi đã xử lý / tôi đã gửi, lọc theo nhóm, loại, hạn, từ khoá. */
  app.get("/api/v1/approvals", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("approval.read");
    const e = ctx.requireEntity();
    const f = z.object({
      tab: z.enum(["pending", "decided", "mine"]).default("pending"),
      group: z.enum(["leave", "time", "pay", "kpi", "people", "other"]).optional(),
      kind: z.string().max(40).optional(),
      due: z.enum(["overdue", "today", "week"]).optional(),
      q: z.string().trim().max(100).optional(),
      cursor: z.string().max(400).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional()
    }).parse(req.query ?? {});
    const nowMs = ctx.now().getTime();
    const vis = await ctx.visibleEmploymentIds();
    const dels = await myDelegations(ctx);
    const all = await loadEntityApprovals(ctx);
    let rows: ListRow[];
    if (f.tab === "pending") rows = all.filter((a) => a.state === "pending" && relation(ctx, a, dels, vis, nowMs).via !== null);
    else if (f.tab === "decided") rows = all.filter((a) => a.decided_by === ctx.user.id || a.delegated_from === ctx.user.id);
    else rows = all.filter((a) => a.requested_by === ctx.user.id);
    const evaluated = f.tab === "pending" ? await evaluatePending(ctx, rows, dels) : rows.map((row) => ({ row, via: null as Via, delegated_from: null, can_decide: false, block_reason: row.state === "pending" ? "Bạn không phải người duyệt yêu cầu này" : "Đã có quyết định", stale: false, self_request: row.requested_by === ctx.user.id }));
    const counts: Record<KindGroup, number> = { leave: 0, time: 0, pay: 0, kpi: 0, people: 0, other: 0 };
    for (const x of evaluated) counts[kindMeta(x.row.kind).group]++;
    const today = ctx.today();
    let list = evaluated;
    if (f.group) list = list.filter((x) => kindMeta(x.row.kind).group === f.group);
    if (f.kind) list = list.filter((x) => x.row.kind === f.kind);
    if (f.due) {
      list = list.filter((x) => {
        const due = iso(x.row.due_at);
        if (!due) return false;
        const ms = Date.parse(due);
        if (f.due === "overdue") return ms < nowMs;
        if (f.due === "today") return due.slice(0, 10) <= today;
        return ms < nowMs + 7 * 86_400_000;
      });
    }
    const names = await userNames(ctx, list.flatMap((x) => [x.row.requested_by, x.row.assignee_id, x.row.decided_by, x.row.delegated_from, x.delegated_from]));
    const emps = await employeeBriefs(ctx, list.map((x) => x.row.requested_for_employment_id));
    if (f.q) {
      const t = f.q.toLowerCase();
      list = list.filter((x) => x.row.title.toLowerCase().includes(t) || (emps.get(x.row.requested_for_employment_id ?? "")?.full_name ?? "").toLowerCase().includes(t) || (emps.get(x.row.requested_for_employment_id ?? "")?.employee_code ?? "").toLowerCase().includes(t));
    }
    // Ưu tiên: quá hạn trước, rồi hạn gần, rồi mới tạo
    list = [...list].sort((a, b) => {
      const da = iso(a.row.due_at) ?? "9999";
      const db = iso(b.row.due_at) ?? "9999";
      return f.tab === "pending" ? da.localeCompare(db) || String(iso(b.row.created_at)).localeCompare(String(iso(a.row.created_at))) : String(iso(b.row.decided_at ?? b.row.created_at)).localeCompare(String(iso(a.row.decided_at ?? a.row.created_at)));
    });
    const { items, page } = pageOf(list, f.cursor, f.limit ?? 50, `${e.id}:${ctx.user.id}:${JSON.stringify({ ...f, cursor: undefined, limit: undefined })}`);
    const activeDel = dels.filter((d) => delegationActive(d, nowMs) || delegationState(d, nowMs) === "scheduled");
    const delNames = await userNames(ctx, activeDel.flatMap((d) => [d.delegator_id, d.delegate_id]));
    return sendOk(reply, {
      tab: f.tab,
      counts,
      total_pending: f.tab === "pending" ? evaluated.length : null,
      items: items.map((x) => ({ ...serialize(x.row, names, emps, nowMs), can_decide: x.can_decide, block_reason: x.block_reason, stale: x.stale, self_request: x.self_request, via: x.via, delegated_from: x.delegated_from ? { id: x.delegated_from, name: actorLabel(x.delegated_from, names) } : null })),
      delegations: activeDel.map((d) => ({ id: d.id, role: d.delegator_id === ctx.user.id ? "delegator" : "delegate", delegator: { id: d.delegator_id, name: actorLabel(d.delegator_id, delNames) }, delegate: { id: d.delegate_id, name: actorLabel(d.delegate_id, delNames) }, kinds: d.kinds, valid_from: iso(d.valid_from), valid_to: iso(d.valid_to), state: delegationState(d, nowMs) }))
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page });
  });

  /** Chi tiết yêu cầu: đối tượng, phiên bản/hash, trước/sau, bằng chứng, blocker, luồng xử lý. */
  app.get("/api/v1/approvals/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("approval.read");
    ctx.requireEntity();
    const { id } = req.params as { id: string };
    const nowMs = ctx.now().getTime();
    const vis = await ctx.visibleEmploymentIds();
    const dels = await myDelegations(ctx);
    const row = (await loadEntityApprovals(ctx, [id]))[0];
    if (!row) throw new DomainError("NOT_FOUND");
    const rel = relation(ctx, row, dels, vis, nowMs);
    const visible = (row.state === "pending" && rel.via !== null) || row.requested_by === ctx.user.id || row.decided_by === ctx.user.id || row.delegated_from === ctx.user.id || (row.state !== "pending" && rel.via !== null);
    if (!visible) throw new DomainError("NOT_FOUND");
    const ev = row.state === "pending" && rel.via !== null ? (await evaluatePending(ctx, [row], dels))[0] : { can_decide: false, block_reason: row.state === "pending" ? "Bạn không phải người duyệt yêu cầu này" : "Đã có quyết định", stale: false, self_request: row.requested_by === ctx.user.id, via: rel.via, delegated_from: rel.delegated_from };
    const names = await userNames(ctx, [row.requested_by, row.assignee_id, row.decided_by, row.delegated_from, ev.delegated_from]);
    const emps = await employeeBriefs(ctx, [row.requested_for_employment_id]);
    const redacted = new Set<string>();
    const subject = await subjectDetail(ctx, row, redacted);
    const base = serialize(row, names, emps, nowMs);
    const timeline = [
      { at: base.created_at, title: "Người lập gửi yêu cầu", actor: base.requested_by.name, state: "done" },
      row.state === "pending"
        ? { at: null, title: "Chờ người duyệt", actor: base.assignee.name ?? base.assignee.role_label, state: "current" }
        : { at: base.decision?.decided_at ?? null, title: row.state === "approved" ? "Đã duyệt" : row.state === "rejected" ? "Đã từ chối / yêu cầu sửa" : `Trạng thái: ${row.state}`, actor: base.decision?.decided_by.name ?? null, state: "done" },
      { at: row.state === "approved" ? base.decision?.decided_at ?? null : null, title: "Hoàn tất: cập nhật kết quả và hiệu lực thay đổi", actor: null, state: row.state === "approved" ? "done" : "todo" }
    ];
    return sendOk(reply, {
      ...base,
      can_decide: ev.can_decide,
      block_reason: ev.block_reason,
      stale: ev.stale,
      self_request: ev.self_request,
      via: ev.via,
      delegated_from: ev.delegated_from ? { id: ev.delegated_from, name: actorLabel(ev.delegated_from, names) } : null,
      handler_registered: Boolean(approvalHandler(row.kind)),
      subject,
      timeline
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", redacted_fields: [...redacted], version: Number(row.version) }));
  });

  /** Quyết định (duyệt / từ chối / yêu cầu sửa). Idempotency-Key bắt buộc: gửi lại cùng khoá trả cùng kết quả (T064). */
  app.post("/api/v1/approvals/:id/decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals/:id/decisions", async () => {
      const ctx = req.ctx;
      ctx.require("approval.decide");
      ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = DecisionBody.parse(req.body ?? {});
      const dels = await myDelegations(ctx);
      try {
        const res = await decideOne(ctx, id, body, dels);
        const names = await userNames(ctx, [res.approval.requested_by, res.approval.assignee_id]);
        return { status: 200, body: { data: { approval: { id: res.approval.id, kind: res.approval.kind, state: res.approval.state, version: Number(res.approval.version), subject_hash: res.approval.subject_hash, requested_by: actorLabel(res.approval.requested_by, names) }, decision: body.decision, result: res.result ?? null }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
      } catch (err) {
        await auditDenied(ctx, id, err);
        throw err;
      }
    }, { required: true })
  );

  /** Duyệt hàng loạt: chỉ cùng một loại; mỗi yêu cầu kiểm tra quyền, hash, hạn riêng và ghi trong transaction riêng. */
  app.post("/api/v1/approvals/bulk-decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals/bulk-decisions", async () => {
      const ctx = req.ctx;
      ctx.require("approval.decide");
      ctx.requireEntity();
      const body = z.strictObject({
        ids: z.array(z.string().min(3).max(80)).min(1).max(50),
        decision: z.enum(["approved", "rejected"]),
        reason: z.string().trim().max(1000).optional().nullable(),
        expected_hashes: z.record(z.string(), z.string().max(200))
      }).parse(req.body ?? {});
      const rows = await loadEntityApprovals(ctx, body.ids);
      const kinds = new Set(rows.map((r) => r.kind));
      if (kinds.size > 1) throw new DomainError("VALIDATION_FAILED", "Chỉ duyệt hàng loạt các yêu cầu cùng loại", { fieldErrors: { ids: "Khác loại phê duyệt" } });
      const dels = await myDelegations(ctx);
      const results: { id: string; ok: boolean; state?: string; code?: string; message?: string }[] = [];
      for (const id of body.ids) {
        try {
          const res = await decideOne(ctx, id, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_hashes[id] ?? null }, dels);
          results.push({ id, ok: true, state: res.approval.state });
        } catch (err) {
          await auditDenied(ctx, id, err).catch(() => undefined);
          results.push({ id, ok: false, code: err instanceof DomainError ? err.code : "INTERNAL", message: err instanceof DomainError ? err.message : "Lỗi hệ thống" });
        }
      }
      return { status: 200, body: { data: { results, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  /** Uỷ quyền của tôi (người uỷ quyền hoặc người nhận) + loại có thể uỷ quyền + ứng viên nhận uỷ quyền. */
  app.get("/api/v1/delegations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("delegation.manage", "approval.read");
    const e = ctx.requireEntity();
    const nowMs = ctx.now().getTime();
    const rows = await myDelegations(ctx);
    const mems = await ctx.q<any>("SELECT user_id, roles, legal_entity_ids, status, valid_from::text AS valid_from, valid_to::text AS valid_to FROM memberships WHERE tenant_id = $1", [ctx.tenant.id]);
    const today = ctx.today();
    const candidates = mems.filter((m) => m.user_id !== ctx.user.id && m.status === "active" && (!m.valid_from || m.valid_from <= today) && (!m.valid_to || today < m.valid_to) && (!m.legal_entity_ids || m.legal_entity_ids.includes(e.id)) && permissionsForRoles(m.roles).has("approval.decide"));
    const names = await userNames(ctx, [...rows.flatMap((d) => [d.delegator_id, d.delegate_id]), ...candidates.map((c) => c.user_id)]);
    return sendOk(reply, {
      items: rows.map((d) => ({ id: d.id, role: d.delegator_id === ctx.user.id ? "delegator" : "delegate", delegator: { id: d.delegator_id, name: actorLabel(d.delegator_id, names) }, delegate: { id: d.delegate_id, name: actorLabel(d.delegate_id, names) }, kinds: d.kinds, kind_labels: d.kinds.map((k) => kindMeta(k).label), valid_from: iso(d.valid_from), valid_to: iso(d.valid_to), reason: d.reason, state: delegationState(d, nowMs), created_at: iso(d.created_at) })),
      delegatable_kinds: delegatableKinds(ctx).map((k) => ({ kind: k, label: kindMeta(k).label, group: kindMeta(k).group })),
      candidates: candidates.map((c) => ({ user_id: c.user_id, name: names.get(c.user_id) ?? c.user_id, roles: c.roles, role_labels: (c.roles as string[]).map((r) => ROLES[r]?.label ?? r) })),
      can_manage: ctx.has("delegation.manage"),
      rules: ["Không uỷ quyền vượt quyền của chính bạn", "Uỷ quyền có thời hạn, tối đa 90 ngày", "Hết hạn giữa chừng thì quyết định bị từ chối khi kiểm tra lại", "Người nhận vẫn không được tự duyệt yêu cầu của chính họ"]
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Tạo uỷ quyền có thời hạn; chỉ các loại chính người uỷ quyền có quyền quyết định. */
  app.post("/api/v1/delegations", async (req, reply) =>
    withIdempotency(req, reply, "POST /delegations", async () => {
      const ctx = req.ctx;
      ctx.require("delegation.manage");
      const e = ctx.requireEntity();
      const body = z.strictObject({
        delegate_user_id: z.string().min(3).max(80),
        kinds: z.array(z.string().min(2).max(40)).min(1).max(20),
        valid_from: z.iso.datetime({ offset: true }),
        valid_to: z.iso.datetime({ offset: true }),
        reason: z.string().trim().min(5, "Tối thiểu 5 ký tự").max(300)
      }).parse(req.body ?? {});
      if (body.delegate_user_id === ctx.user.id) throw new DomainError("VALIDATION_FAILED", "Không thể uỷ quyền cho chính mình", { fieldErrors: { delegate_user_id: "Chọn người khác" } });
      const from = Date.parse(body.valid_from);
      const to = Date.parse(body.valid_to);
      const nowMs = ctx.now().getTime();
      if (to <= from) throw new DomainError("VALIDATION_FAILED", "Thời hạn kết thúc phải sau thời điểm bắt đầu", { fieldErrors: { valid_to: "Phải sau ngày bắt đầu" } });
      if (to <= nowMs) throw new DomainError("VALIDATION_FAILED", "Thời hạn đã qua", { fieldErrors: { valid_to: "Phải ở tương lai" } });
      if (to - from > 90 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Uỷ quyền tối đa 90 ngày", { fieldErrors: { valid_to: "Tối đa 90 ngày" } });
      const kinds = [...new Set(body.kinds)];
      const unknown = kinds.filter((k) => !KIND_META[k]);
      if (unknown.length) throw new DomainError("VALIDATION_FAILED", `Loại phê duyệt không hợp lệ: ${unknown.join(", ")}`, { fieldErrors: { kinds: "Không hợp lệ" } });
      const over = kinds.filter((k) => !ctx.has((approvalHandler(k)?.permission ?? KIND_META[k].permission) as Permission));
      if (over.length) throw new DomainError("SCOPE_DENIED", `Không thể uỷ quyền vượt quyền của bạn: ${over.map((k) => kindMeta(k).label).join(", ")}`, { context: { kinds: over } });
      const mem = (await ctx.q<any>("SELECT user_id, roles, legal_entity_ids, status, valid_from::text AS valid_from, valid_to::text AS valid_to FROM memberships WHERE tenant_id = $1 AND user_id = $2", [ctx.tenant.id, body.delegate_user_id]))[0];
      const today = ctx.today();
      if (!mem || mem.status !== "active" || (mem.valid_from && mem.valid_from > today) || (mem.valid_to && today >= mem.valid_to) || (mem.legal_entity_ids && !mem.legal_entity_ids.includes(e.id))) throw new DomainError("NOT_FOUND", "Không tìm thấy người nhận uỷ quyền trong pháp nhân này");
      if (!permissionsForRoles(mem.roles).has("approval.decide")) throw new DomainError("VALIDATION_FAILED", "Người nhận không có vai trò được phép quyết định phê duyệt", { fieldErrors: { delegate_user_id: "Không đủ vai trò" } });
      const existing = (await myDelegations(ctx)).filter((d) => d.delegator_id === ctx.user.id && d.delegate_id === body.delegate_user_id && d.status === "active" && Date.parse(iso(d.valid_from)!) < to && Date.parse(iso(d.valid_to)!) > from && d.kinds.some((k) => kinds.includes(k)));
      if (existing.length) throw new DomainError("TEMPORAL_OVERLAP", "Đã có uỷ quyền cho người này trùng thời gian và loại phê duyệt", { context: { delegation_ids: existing.map((d) => d.id) } });
      const id = newId("dlg");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO delegations (id, tenant_id, delegator_id, delegate_id, kinds, valid_from, valid_to, reason, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',$9)", [id, ctx.tenant.id, ctx.user.id, body.delegate_user_id, kinds, new Date(from).toISOString(), new Date(to).toISOString(), body.reason, now]);
        await ctx.audit(q, { action: "delegation.created", object_type: "delegation", object_id: id, summary: `Uỷ quyền ${kinds.map((k) => kindMeta(k).label).join(", ")} từ ${new Date(from).toISOString()} đến ${new Date(to).toISOString()}`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "delegation", aggregate_id: id, type: "DelegationCreated", payload: { delegation_id: id, delegator_id: ctx.user.id, delegate_id: body.delegate_user_id, kinds } });
      });
      return { status: 201, body: { data: { id, delegator_id: ctx.user.id, delegate_id: body.delegate_user_id, kinds, valid_from: new Date(from).toISOString(), valid_to: new Date(to).toISOString(), state: from > nowMs ? "scheduled" : "active" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Thu hồi uỷ quyền (người uỷ quyền, hoặc người quản trị uỷ quyền có phạm vi toàn pháp nhân). */
  app.post("/api/v1/delegations/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /delegations/:id/revoke", async () => {
      const ctx = req.ctx;
      ctx.require("delegation.manage");
      ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().min(5, "Tối thiểu 5 ký tự").max(300) }).parse(req.body ?? {});
      const d = (await ctx.q<DelegationRow>("SELECT id, delegator_id, delegate_id, kinds, valid_from, valid_to, reason, status, created_at FROM delegations WHERE id = $1", [id]))[0];
      if (!d || (d.delegator_id !== ctx.user.id && !(ctx.scope.mode === "entity" && ctx.has("access.manage")))) throw new DomainError("NOT_FOUND");
      if (d.status !== "active") throw new DomainError("CONFLICT", `Uỷ quyền đang ở trạng thái ${d.status}`);
      await ctx.tx(async (q) => {
        await q.query("UPDATE delegations SET status = 'revoked' WHERE id = $1 AND status = 'active'", [id]);
        await ctx.audit(q, { action: "delegation.revoked", object_type: "delegation", object_id: id, summary: "Thu hồi uỷ quyền phê duyệt", reason: body.reason });
      });
      return { status: 200, body: { data: { id, state: "revoked" }, meta: ctx.meta() } };
    }, { required: true })
  );
}

export { maskValue };
