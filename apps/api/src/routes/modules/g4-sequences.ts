/**
 * M18 Kịch bản và chuỗi chăm sóc (đặc tả mục 8, 10; AC17).
 * - Tạo/sửa bước (kênh, chờ, mẫu, điều kiện dừng, quota, nhóm khách từ phân khúc) khi còn nháp; gửi duyệt → approval_requests
 *   (object_type "sequence", handler đăng ký ở lib/approvals); duyệt bằng /sequences/:id/approve hoặc /approvals/:id/decide (G5).
 * - Bật/tạm dừng/dừng tôn trọng automation_freezes (scope sequence hoặc toàn doanh nghiệp). Bật chuỗi/ghi danh cần
 *   sequence.manage hoặc inbox.bulk_send; AI không tự gửi.
 * - Scheduler: TRƯỚC MỖI BƯỚC kiểm lại quyền liên hệ + suppression, khách đã trả lời, đổi chủ sở hữu, cơ hội đã đóng, quota.
 *   Từ chối liên hệ → dừng ngay + ghi lý do (AC17). Kênh chưa hỗ trợ → tạo nhiệm vụ thủ công (không giả đã gửi).
 *   Mỗi bước chạy tối đa một lần (unique enrollment_id + step_no).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { assertTransition, localParts, localToUtc, newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { enqueueJob, writeAudit, writeOutbox, type RuntimeDeps } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { customerVisibilitySql } from "../../lib/access";
import { approvalHandler, createApprovalRequest, invalidatePendingApprovals, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import { assertVersion, isFrozen, lite, membersLite } from "../../lib/common";
import { contactability } from "../../lib/crm";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { realtime } from "../../realtime";
import type { ServerDeps } from "../../server";
import { CHANNEL_LABEL, PURPOSE_LABEL, RUN_STATUS_LABEL, SEQ_STATUS_LABEL, connectorFor, connectorForQ, consentChannel, primaryContactQ, qOf, renderTemplate, sandboxProvider } from "./g4-shared";

const zId = z.string().min(1).max(80);
const PURPOSES = ["care", "transactional", "marketing"] as const;

export const zStep = z.strictObject({
  step_no: z.number().int().min(1).max(20),
  channel: z.enum(["email", "zalo", "sms", "phone"]),
  action: z.enum(["send", "task"]),
  wait_hours: z.number().int().min(0).max(24 * 60),
  template_id: zId.nullable().optional(),
  task_title: z.string().trim().max(200).nullable().optional(),
  note: z.string().trim().max(300).nullable().optional()
});
export type Step = z.infer<typeof zStep>;

const zStopRules = z.strictObject({
  on_reply: z.boolean().optional(),
  on_opt_out: z.literal(true, { message: "Không tắt được điều kiện dừng khi khách từ chối liên hệ" }).optional(),
  on_owner_change: z.boolean().optional(),
  on_opportunity_closed: z.boolean().optional()
});

const zSeqBody = {
  name: z.string().trim().min(3, "Tên tối thiểu 3 ký tự").max(150),
  purpose: z.enum(PURPOSES),
  segment_id: zId.nullable().optional(),
  steps: z.array(zStep).min(1, "Cần ít nhất một bước").max(12),
  stop_rules: zStopRules.optional(),
  daily_quota: z.number().int().min(1).max(5000)
};
const zCreate = z.strictObject(zSeqBody);
const zPatch = z.strictObject({ name: zSeqBody.name.optional(), purpose: zSeqBody.purpose.optional(), segment_id: zSeqBody.segment_id, steps: zSeqBody.steps.optional(), stop_rules: zSeqBody.stop_rules, daily_quota: zSeqBody.daily_quota.optional(), expected_version: z.number().int() });

function parseJson<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback;
  if (typeof v === "string") {
    try { return JSON.parse(v) as T; } catch { return fallback; }
  }
  return v as T;
}

function normRules(r: unknown) {
  const x = parseJson<Record<string, boolean>>(r, {});
  return { on_reply: x.on_reply !== false, on_opt_out: true, on_owner_change: x.on_owner_change !== false, on_opportunity_closed: x.on_opportunity_closed !== false };
}

export function sequenceHash(s: { name: string; purpose: string; segment_id: string | null; steps: unknown; stop_rules: unknown; daily_quota: number }): string {
  return hashPayload({ name: s.name, purpose: s.purpose, segment_id: s.segment_id ?? null, steps: parseJson(s.steps, []), stop_rules: normRules(s.stop_rules), daily_quota: Number(s.daily_quota) });
}

async function validateSteps(ctx: Ctx, steps: Step[], purpose: string): Promise<Step[]> {
  const fe: Record<string, string> = {};
  const sorted = [...steps].sort((a, b) => a.step_no - b.step_no);
  sorted.forEach((s, i) => { if (s.step_no !== i + 1) fe[`steps.${i}.step_no`] = "Số bước phải liên tục từ 1"; });
  const tplIds = [...new Set(sorted.map((s) => s.template_id).filter(Boolean))] as string[];
  const tpls = new Map((tplIds.length ? await ctx.q("SELECT id, channel, purpose, active FROM message_templates WHERE id = ANY($1)", [tplIds]) : []).map((t: any) => [t.id, t]));
  sorted.forEach((s, i) => {
    if (s.action === "send") {
      if (s.channel === "phone") fe[`steps.${i}.channel`] = "Kênh điện thoại chỉ dùng cho bước tạo việc";
      const t = s.template_id ? tpls.get(s.template_id) : null;
      if (!t) fe[`steps.${i}.template_id`] = "Bước gửi cần mẫu đã duyệt";
      else if (!t.active) fe[`steps.${i}.template_id`] = "Mẫu đã ngừng";
      else if (t.channel !== s.channel) fe[`steps.${i}.template_id`] = "Mẫu không dùng cho kênh này";
      else if (t.purpose !== purpose) fe[`steps.${i}.template_id`] = `Mẫu thuộc mục đích ${PURPOSE_LABEL[t.purpose]}, khác mục đích chuỗi`;
    } else if (!s.task_title?.trim()) fe[`steps.${i}.task_title`] = "Bước tạo việc cần tên việc";
  });
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Các bước của chuỗi chưa hợp lệ", { fieldErrors: fe });
  return sorted.map((s) => ({ step_no: s.step_no, channel: s.channel, action: s.action, wait_hours: s.wait_hours, template_id: s.action === "send" ? s.template_id ?? null : null, task_title: s.action === "task" ? s.task_title ?? null : null, note: s.note ?? null }));
}

async function validateSegment(ctx: Ctx, segmentId: string | null | undefined) {
  if (!segmentId) return;
  const p: unknown[] = [segmentId, ctx.member.id, ctx.teamIds];
  const ok = (await ctx.q(`SELECT 1 FROM customer_segments WHERE id = $1 AND (${ctx.scope === "tenant" ? "TRUE" : "visibility = 'tenant' OR owner_id = $2 OR (visibility = 'team' AND team_id = ANY($3))"})`, p)).length > 0;
  if (!ok) throw new DomainError("VALIDATION_FAILED", "Phân khúc không tồn tại hoặc ngoài phạm vi", { fieldErrors: { segment_id: "Không hợp lệ" } });
}

function canManage(ctx: Ctx): boolean {
  return ctx.has("sequence.manage") || ctx.has("inbox.bulk_send");
}

async function loadSequence(ctx: Ctx, id: string) {
  ctx.requireAny("sequence.manage", "sequence.approve", "inbox.read", "inbox.bulk_send");
  const s = (await ctx.q("SELECT * FROM care_sequences WHERE id = $1", [id]))[0];
  if (!s) throw new DomainError("NOT_FOUND");
  return s;
}

async function editableBy(ctx: Ctx, s: Record<string, any>): Promise<boolean> {
  if (!ctx.has("sequence.manage")) return false;
  if (s.owner_id === ctx.member.id || ctx.scope === "tenant") return true;
  if (ctx.scope === "team" && ctx.ledTeamIds.length) return (await ctx.q("SELECT 1 FROM team_memberships WHERE member_id = $1 AND team_id = ANY($2) LIMIT 1", [s.owner_id, ctx.ledTeamIds])).length > 0;
  return false;
}

async function sequenceDetail(ctx: Ctx, id: string) {
  const s = await loadSequence(ctx, id);
  const steps = parseJson<Step[]>(s.steps, []);
  const tplIds = [...new Set(steps.map((x) => x.template_id).filter(Boolean))] as string[];
  const tpls = new Map((tplIds.length ? await ctx.q("SELECT id, name, channel, purpose, body, active FROM message_templates WHERE id = ANY($1)", [tplIds]) : []).map((t: any) => [t.id, t]));
  const conns = new Map<string, Awaited<ReturnType<typeof connectorFor>>>();
  for (const ch of new Set(steps.map((x) => x.channel))) if (ch !== "phone") conns.set(ch, await connectorFor(ctx, ch));
  const ep: unknown[] = [id];
  const enrollments = await ctx.q(`SELECT e.*, c.code AS customer_code, c.display_name AS customer_name, c.owner_id AS customer_owner_id FROM sequence_enrollments e JOIN customers c ON c.id = e.customer_id WHERE e.sequence_id = $1 AND ${customerVisibilitySql(ctx, "c", ep)} ORDER BY (e.status = 'active') DESC, e.next_run_at NULLS LAST, e.enrolled_at DESC`, ep);
  const eids = enrollments.map((e: any) => e.id);
  const runs = eids.length ? await ctx.q("SELECT * FROM sequence_step_runs WHERE enrollment_id = ANY($1) ORDER BY ran_at DESC", [eids]) : [];
  const contactIds = enrollments.map((e: any) => e.contact_id).filter(Boolean);
  const contacts = new Map((contactIds.length ? await ctx.q("SELECT id, display_name FROM contacts WHERE id = ANY($1)", [contactIds]) : []).map((c: any) => [c.id, c]));
  const apr = (await ctx.q("SELECT * FROM approval_requests WHERE object_type = 'sequence' AND object_id = $1 ORDER BY requested_at DESC LIMIT 1", [id]))[0] ?? null;
  const decisions = apr ? await ctx.q("SELECT decision, reason, decided_by, decided_at, outcome FROM approval_decisions WHERE request_id = $1 ORDER BY decided_at", [apr.id]) : [];
  const seg = s.segment_id ? (await ctx.q("SELECT id, name, kind, match_count, last_computed_at FROM customer_segments WHERE id = $1", [s.segment_id]))[0] ?? null : null;
  const fr = await isFrozen(ctx, { sequence_id: id });
  const members = await membersLite(ctx, [s.owner_id, s.approver_id, apr?.requested_by, ...(apr?.approver_member_ids ?? []), ...decisions.map((d: any) => d.decided_by), ...enrollments.map((e: any) => e.customer_owner_id)]);
  const today = localParts(ctx.now(), ctx.tenant.timezone).date;
  const dayStart = new Date(localToUtc(today, "00:00", ctx.tenant.timezone)).toISOString();
  const sentToday = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM sequence_step_runs r JOIN sequence_enrollments e ON e.id = r.enrollment_id WHERE e.sequence_id = $1 AND r.status = 'sent' AND r.ran_at >= $2", [id, dayStart]))[0]?.n ?? 0;
  const editable = await editableBy(ctx, s);
  const isApprover = ctx.has("sequence.approve") && apr?.status === "pending" && apr.requested_by !== ctx.member.id && s.owner_id !== ctx.member.id;
  const counts = { active: 0, completed: 0, stopped: 0 } as Record<string, number>;
  for (const e of enrollments) counts[e.status] = (counts[e.status] ?? 0) + 1;
  return {
    id: s.id, name: s.name, purpose: s.purpose, purpose_label: PURPOSE_LABEL[s.purpose] ?? s.purpose, status: s.status, status_label: SEQ_STATUS_LABEL[s.status] ?? s.status,
    segment: seg ? { id: seg.id, name: seg.name, kind: seg.kind, match_count: seg.match_count ?? null, last_computed_at: iso(seg.last_computed_at) } : null,
    steps: steps.map((x) => {
      const t = x.template_id ? tpls.get(x.template_id) : null;
      const c = conns.get(x.channel);
      return {
        ...x, channel_label: CHANNEL_LABEL[x.channel] ?? x.channel,
        template: t ? { id: t.id, name: t.name, channel: t.channel, purpose: t.purpose, body: t.body, active: t.active } : null,
        delivery: x.action === "task" ? { mode: "manual_task", label: "Tạo việc nội bộ, không tự liên hệ khách" } : c?.can_send ? { mode: "send", label: `Gửi qua ${c.name}` } : { mode: "manual_task", label: `${c?.name ?? CHANNEL_LABEL[x.channel]} chưa kết nối: chuyển thành việc gửi thủ công, không giả đã gửi` }
      };
    }),
    stop_rules: normRules(s.stop_rules),
    daily_quota: Number(s.daily_quota),
    sent_today: sentToday,
    owner: lite(members, s.owner_id), approver: lite(members, s.approver_id), submitted_at: iso(s.submitted_at), approved_at: iso(s.approved_at), stopped_reason: s.stopped_reason ?? null,
    approval: apr ? { id: apr.id, status: apr.status, requested_by: lite(members, apr.requested_by), requested_at: iso(apr.requested_at), approvers: (apr.approver_member_ids ?? []).map((m: string) => lite(members, m)).filter(Boolean), decided_at: iso(apr.decided_at), decision_reason: apr.decision_reason ?? null, invalidated_reason: apr.invalidated_reason ?? null, version: Number(apr.version), decisions: decisions.map((d: any) => ({ ...d, decided_by: lite(members, d.decided_by), decided_at: iso(d.decided_at) })) } : null,
    freeze: fr,
    counts,
    enrollments: enrollments.map((e: any) => ({
      id: e.id, customer: { id: e.customer_id, code: e.customer_code, name: e.customer_name, link: `/customers/${e.customer_id}` }, contact: e.contact_id ? { id: e.contact_id, name: contacts.get(e.contact_id)?.display_name ?? null } : null,
      owner: lite(members, e.customer_owner_id), current_step: e.current_step, status: e.status, status_label: e.status === "active" ? "Đang chờ bước tiếp" : e.status === "completed" ? "Hoàn tất" : "Đã dừng",
      next_run_at: iso(e.next_run_at), stop_reason: e.stop_reason ?? null, stopped_at: iso(e.stopped_at), enrolled_at: iso(e.enrolled_at), version: Number(e.version),
      runs: runs.filter((r: any) => r.enrollment_id === e.id).map((r: any) => ({ id: r.id, step_no: r.step_no, status: r.status, status_label: RUN_STATUS_LABEL[r.status] ?? r.status, reason: r.reason ?? null, message_id: r.message_id ?? null, activity_id: r.activity_id ?? null, ran_at: iso(r.ran_at) }))
    })),
    can: {
      edit: editable && ["draft", "pending_approval"].includes(s.status),
      submit: editable && s.status === "draft",
      approve: isApprover,
      activate: canManage(ctx) && s.status === "paused" && Boolean(s.approved_at) && !fr.frozen,
      pause: canManage(ctx) && s.status === "active",
      stop: canManage(ctx) && ["active", "paused"].includes(s.status),
      enroll: canManage(ctx) && s.status !== "stopped",
      duplicate: ctx.has("sequence.manage")
    },
    reasons: {
      approve: !ctx.has("sequence.approve") ? "Chỉ người có quyền duyệt chuỗi (giám đốc kinh doanh)" : apr?.status !== "pending" ? "Không có yêu cầu duyệt đang chờ" : apr.requested_by === ctx.member.id || s.owner_id === ctx.member.id ? "Người đề nghị/soạn chuỗi không tự duyệt" : null,
      activate: fr.frozen ? `Tự động hoá đang dừng: ${fr.reason}` : !s.approved_at ? "Chuỗi cần được duyệt trước khi bật" : null,
      manage: canManage(ctx) ? null : "Cần quyền quản lý chuỗi hoặc gửi hàng loạt"
    },
    created_at: iso(s.created_at), updated_at: iso(s.updated_at), version: Number(s.version)
  };
}

// ---------------------------------------------------------------- tập khách (xem trước hợp lệ/không hợp lệ)

interface Candidate { customer_id: string; code: string | null; name: string | null; contact_id: string | null; contact_name: string | null; owner_id: string | null; opportunity_id: string | null; valid: boolean; reason: string | null }

async function evaluateCandidates(ctx: Ctx, s: Record<string, any>, ids: string[]): Promise<Candidate[]> {
  const steps = parseJson<Step[]>(s.steps, []);
  const first = steps.find((x) => x.step_no === 1) ?? steps[0];
  const vp: unknown[] = [ids];
  const visible = new Map((ids.length ? await ctx.q(`SELECT c.id, c.code, c.display_name, c.owner_id FROM customers c WHERE c.id = ANY($1) AND c.merged_into_id IS NULL AND ${customerVisibilitySql(ctx, "c", vp)}`, vp) : []).map((c: any) => [c.id, c]));
  const enrolled = new Set((ids.length ? await ctx.q<{ customer_id: string }>("SELECT customer_id FROM sequence_enrollments WHERE sequence_id = $1 AND customer_id = ANY($2)", [s.id, ids]) : []).map((r) => r.customer_id));
  const q = qOf(ctx);
  const out: Candidate[] = [];
  for (const id of ids) {
    const c = visible.get(id);
    if (!c) { out.push({ customer_id: id, code: null, name: null, contact_id: null, contact_name: null, owner_id: null, opportunity_id: null, valid: false, reason: "Không tìm thấy trong phạm vi của bạn" }); continue; }
    const contact = await primaryContactQ(q, id);
    const opp = (await ctx.q<{ id: string }>("SELECT id FROM opportunities WHERE customer_id = $1 AND status = 'open' ORDER BY updated_at DESC LIMIT 1", [id]))[0];
    const base = { customer_id: id, code: c.code, name: c.display_name, contact_id: contact?.id ?? null, contact_name: contact?.display_name ?? null, owner_id: c.owner_id, opportunity_id: opp?.id ?? null };
    if (enrolled.has(id)) { out.push({ ...base, valid: false, reason: "Đã có trong chuỗi" }); continue; }
    if (!contact) { out.push({ ...base, valid: false, reason: "Chưa có người liên hệ" }); continue; }
    if (first) {
      const ca = await contactability(q, { customer_id: id, contact_id: contact.id, lead_id: null, channel: consentChannel(first.channel), purpose: s.purpose });
      if (!ca.allowed) { out.push({ ...base, valid: false, reason: ca.reason }); continue; }
    }
    out.push({ ...base, valid: true, reason: null });
  }
  return out;
}

async function segmentCustomerIds(ctx: Ctx, segmentId: string | null): Promise<string[]> {
  if (!segmentId) return [];
  return (await ctx.q<{ customer_id: string }>("SELECT customer_id FROM segment_members WHERE segment_id = $1 ORDER BY added_at LIMIT 500", [segmentId])).map((r) => r.customer_id);
}

// ---------------------------------------------------------------- chạy bước (scheduler)

function addHours(isoStr: string, h: number): string {
  return new Date(Date.parse(isoStr) + h * 3_600_000).toISOString();
}

async function frozenQ(q: Queryable, sequenceId: string): Promise<string | null> {
  const r = (await q.query<{ reason: string }>("SELECT reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'sequence' AND scope_id = $1)) LIMIT 1", [sequenceId])).rows[0];
  return r?.reason ?? null;
}

export interface StepOutcome { enrollment_id: string; step_no: number | null; status: "sent" | "failed" | "blocked" | "skipped" | "manual_task" | "completed" | "deferred" | "frozen" | "noop"; reason: string | null; notify_ids: string[]; thread_id?: string | null; activity_id?: string | null }

/** Chạy bước đến hạn của một khách trong chuỗi. Toàn bộ kiểm tra + tác dụng trong MỘT transaction; step run unique chống chạy lặp. */
export async function runEnrollmentStep(deps: Pick<RuntimeDeps, "db" | "clock">, tenantId: string, enrollmentId: string): Promise<StepOutcome | null> {
  const now = deps.clock.nowIso();
  const res = await deps.db.tenantTx(tenantId, async (q): Promise<StepOutcome | null> => {
    const e = (await q.query<any>("SELECT * FROM sequence_enrollments WHERE id = $1 AND status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= $2", [enrollmentId, now])).rows[0];
    if (!e) return null;
    const s = (await q.query<any>("SELECT * FROM care_sequences WHERE id = $1", [e.sequence_id])).rows[0];
    if (!s || s.status !== "active") return null;
    const fr = await frozenQ(q, s.id);
    if (fr) return { enrollment_id: e.id, step_no: e.current_step, status: "frozen", reason: fr, notify_ids: [] };
    const steps = parseJson<Step[]>(s.steps, []);
    const rules = normRules(s.stop_rules);
    const step = steps.find((x) => x.step_no === e.current_step);
    const audit = (action: string, summary: string, after: unknown, reason?: string | null) => writeAudit(q, { tenant_id: tenantId, actor_id: "system", actor_name: "Bộ chạy chuỗi chăm sóc", actor_type: "system", action, object_type: "sequence_enrollment", object_id: e.id, summary, reason: reason ?? null, after, trace_id: `trc_seq_${e.id}`, at: now });
    if (!step) {
      await q.query("UPDATE sequence_enrollments SET status = 'completed', next_run_at = NULL, version = version + 1 WHERE id = $1", [e.id]);
      return { enrollment_id: e.id, step_no: null, status: "completed", reason: null, notify_ids: [] };
    }
    const ranBefore = (await q.query("SELECT 1 FROM sequence_step_runs WHERE enrollment_id = $1 AND step_no = $2", [e.id, step.step_no])).rows.length > 0;
    const advance = async () => {
      const next = steps.find((x) => x.step_no === step.step_no + 1);
      if (next) await q.query("UPDATE sequence_enrollments SET current_step = $2, next_run_at = $3, version = version + 1 WHERE id = $1", [e.id, next.step_no, addHours(now, next.wait_hours)]);
      else await q.query("UPDATE sequence_enrollments SET status = 'completed', next_run_at = NULL, version = version + 1 WHERE id = $1", [e.id]);
    };
    if (ranBefore) {
      await advance();
      return { enrollment_id: e.id, step_no: step.step_no, status: "noop", reason: "Bước đã chạy trước đó (không chạy lặp)", notify_ids: [] };
    }
    const cust = (await q.query<any>("SELECT id, code, display_name, owner_id, merged_into_id FROM customers WHERE id = $1", [e.customer_id])).rows[0];
    const contact = e.contact_id ? (await q.query<any>("SELECT id, display_name, email, phone FROM contacts WHERE id = $1", [e.contact_id])).rows[0] ?? null : await primaryContactQ(q, e.customer_id);
    const ownerNow = cust?.owner_id ?? null;
    const recipients = [...new Set([ownerNow, s.owner_id].filter(Boolean))] as string[];
    const runId = newId("ssr");

    const stop = async (reason: string, status: "blocked" | "skipped"): Promise<StepOutcome> => {
      await q.query("INSERT INTO sequence_step_runs (id, tenant_id, enrollment_id, step_no, status, reason, ran_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (enrollment_id, step_no) DO NOTHING", [runId, tenantId, e.id, step.step_no, status, reason, now]);
      const full = `Dừng trước bước ${step.step_no}: ${reason}`;
      await q.query("UPDATE sequence_enrollments SET status = 'stopped', stop_reason = $2, stopped_at = $3, next_run_at = NULL, version = version + 1 WHERE id = $1", [e.id, full, now]);
      await audit("sequence.enrollment_stopped", `Dừng chuỗi "${s.name}" cho ${cust?.display_name ?? e.customer_id}`, { step_no: step.step_no, status }, full);
      await writeOutbox(q, { tenant_id: tenantId, aggregate_type: "sequence_enrollment", aggregate_id: e.id, aggregate_version: Number(e.version) + 1, type: "SequenceEnrollmentStopped", payload: { enrollment_id: e.id, sequence_id: s.id, customer_id: e.customer_id, step_no: step.step_no, reason: status }, correlation_id: `trc_seq_${e.id}`, actor_ref: "system", at: now });
      await notify(q, { tenant_id: tenantId, member_ids: recipients, kind: "sequence_stopped", title: `Dừng chuỗi chăm sóc: ${cust?.display_name ?? "khách"}`, body: full, link: `/sequences?id=${s.id}`, object_type: "sequence_enrollment", object_id: e.id, priority: status === "blocked" ? "high" : "normal", skip_actor: false, at: now });
      return { enrollment_id: e.id, step_no: step.step_no, status, reason: full, notify_ids: recipients };
    };

    // 1. Quyền liên hệ + danh sách chặn đọc lại NGAY TRƯỚC KHI GỬI (AC17): từ chối → dừng ngay, ghi lý do
    if (!cust || cust.merged_into_id) return stop("Khách đã được hợp nhất hoặc không còn tồn tại", "skipped");
    const ca = await contactability(q, { customer_id: e.customer_id, contact_id: contact?.id ?? null, lead_id: null, channel: consentChannel(step.channel), purpose: s.purpose });
    if (!ca.allowed) return stop(ca.reason ?? "Khách đã từ chối liên hệ", "blocked");
    // 2. Khách đã trả lời từ khi vào chuỗi
    if (rules.on_reply) {
      const r = await q.query("SELECT 1 FROM inbox_messages m JOIN inbox_threads t ON t.id = m.thread_id WHERE t.customer_id = $1 AND m.direction = 'in' AND m.created_at > $2 LIMIT 1", [e.customer_id, e.enrolled_at]);
      if (r.rows.length) return stop("Khách đã trả lời; chuyển người phụ trách xử lý trực tiếp", "skipped");
    }
    // 3. Đổi chủ sở hữu
    if (rules.on_owner_change && e.owner_id_at_enroll && ownerNow !== e.owner_id_at_enroll) return stop("Khách đã đổi người phụ trách; người phụ trách mới cần đánh giá lại chuỗi", "skipped");
    // 4. Cơ hội đã đóng
    if (rules.on_opportunity_closed && e.opportunity_id) {
      const o = (await q.query<{ status: string; code: string }>("SELECT status, code FROM opportunities WHERE id = $1", [e.opportunity_id])).rows[0];
      if (!o || o.status !== "open") return stop(`Cơ hội ${o?.code ?? ""} đã đóng (thắng/mất)`.replace("  ", " "), "skipped");
    }
    // 5. Hạn mức gửi trong ngày
    const tz = (await q.query<{ timezone: string }>("SELECT timezone FROM tenants WHERE id = $1", [tenantId])).rows[0]?.timezone ?? "Asia/Ho_Chi_Minh";
    if (step.action === "send") {
      const today = localParts(now, tz).date;
      const dayStart = new Date(localToUtc(today, "00:00", tz)).toISOString();
      const used = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM sequence_step_runs r JOIN sequence_enrollments e2 ON e2.id = r.enrollment_id WHERE e2.sequence_id = $1 AND r.status = 'sent' AND r.ran_at >= $2", [s.id, dayStart])).rows[0]?.n ?? 0;
      if (used >= Number(s.daily_quota)) {
        const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        await q.query("UPDATE sequence_enrollments SET next_run_at = $2, version = version + 1 WHERE id = $1", [e.id, new Date(localToUtc(tomorrow, "08:00", tz)).toISOString()]);
        return { enrollment_id: e.id, step_no: step.step_no, status: "deferred", reason: `Đã đủ hạn mức ${s.daily_quota} tin/ngày; dời sang 08:00 ngày mai`, notify_ids: [] };
      }
    }
    // Ghi nhận chạy bước TRƯỚC tác dụng (unique enrollment_id + step_no): worker khác đã chạy → bỏ qua
    const ins = await q.query("INSERT INTO sequence_step_runs (id, tenant_id, enrollment_id, step_no, status, ran_at) VALUES ($1,$2,$3,$4,'sent',$5) ON CONFLICT (enrollment_id, step_no) DO NOTHING RETURNING id", [runId, tenantId, e.id, step.step_no, now]);
    if (!ins.rows.length) return null;
    const ownerForTask = ownerNow ?? s.owner_id;
    const vars = { ten_lien_he: contact?.display_name ?? cust.display_name, ten_khach: cust.display_name, ten_sales: null };
    const insertTask = async (kind: "task" | "call", subject: string, body: string | null): Promise<string> => {
      const aid = newId("act");
      await q.query(
        "INSERT INTO activities (id, tenant_id, kind, subject, body, customer_id, contact_id, opportunity_id, owner_id, status, due_at, timezone, source, source_ref, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'planned',$10,$11,'sequence',$12,'system',$13,$13,1)",
        [aid, tenantId, kind, subject.slice(0, 200), body, e.customer_id, contact?.id ?? null, e.opportunity_id ?? null, ownerForTask, addHours(now, 4), tz, runId, now]
      );
      return aid;
    };
    let status: StepOutcome["status"] = "sent";
    let reason: string | null = null;
    let messageId: string | null = null;
    let activityId: string | null = null;
    let threadId: string | null = null;
    if (step.action === "send") {
      const tpl = step.template_id ? (await q.query<any>("SELECT * FROM message_templates WHERE id = $1", [step.template_id])).rows[0] : null;
      const conn = await connectorForQ(q, step.channel);
      if (!tpl || !tpl.active) {
        status = "failed";
        reason = "Mẫu của bước đã ngừng hoặc không tồn tại; cần cập nhật chuỗi";
      } else if (!conn.can_send) {
        // Nhà cung cấp chưa hỗ trợ → nhiệm vụ thủ công thay vì giả đã gửi
        activityId = await insertTask("task", `Gửi thủ công qua ${CHANNEL_LABEL[step.channel] ?? step.channel}: ${tpl.name}`, `${renderTemplate(tpl.body, vars)}\n\n(${conn.name} chưa kết nối nên chuỗi không tự gửi. Kiểm tra lại quyền liên hệ trước khi gửi thủ công.)`);
        status = "manual_task";
        reason = `${conn.name} chưa hỗ trợ gửi: đã tạo việc gửi thủ công`;
      } else {
        const address = step.channel === "email" ? contact?.email ?? null : contact?.phone ?? null;
        const provider = sandboxProvider(address);
        threadId = (await q.query<{ id: string }>("SELECT id FROM inbox_threads WHERE customer_id = $1 AND contact_id IS NOT DISTINCT FROM $2 AND channel = $3 AND status <> 'closed' ORDER BY last_message_at DESC NULLS LAST LIMIT 1", [e.customer_id, contact?.id ?? null, step.channel])).rows[0]?.id ?? null;
        if (!threadId) {
          threadId = newId("thr");
          await q.query("INSERT INTO inbox_threads (id, tenant_id, channel, connector_id, customer_id, contact_id, owner_id, subject, status, unread_count, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'open',0,$9,$9,1)", [threadId, tenantId, step.channel, conn.id, e.customer_id, contact?.id ?? null, ownerForTask, tpl.name, now]);
        }
        messageId = newId("msg");
        await q.query(
          "INSERT INTO inbox_messages (id, tenant_id, thread_id, direction, body, client_msg_id, status, provider_message_id, provider_status_at, error_code, error_detail, attempts, template_id, purpose, sequence_run_id, created_at, sent_at, version) VALUES ($1,$2,$3,'out',$4,$5,$6,$7,$8,$9,$10,1,$11,$12,$13,$8,$14,1) ON CONFLICT (thread_id, client_msg_id) WHERE client_msg_id IS NOT NULL DO NOTHING",
          [messageId, tenantId, threadId, renderTemplate(tpl.body, vars), `seq:${e.id}:${step.step_no}`, provider.ok ? "sent" : "failed", provider.ok ? `sbx_${messageId.slice(4)}` : null, now, provider.ok ? null : provider.code, provider.ok ? null : provider.detail, tpl.id, s.purpose, runId, provider.ok ? now : null]
        );
        await q.query("UPDATE inbox_threads SET last_message_at = $2, updated_at = $2, version = version + 1 WHERE id = $1", [threadId, now]);
        if (provider.ok) await enqueueJob(q, { tenant_id: tenantId, queue: "integration", kind: "g4_message_receipt", payload: { message_id: messageId, thread_id: threadId }, dedupe_key: `g4_receipt:${messageId}`, correlation_id: `trc_seq_${e.id}`, run_after: now });
        status = provider.ok ? "sent" : "failed";
        reason = provider.ok ? null : provider.detail;
      }
    } else {
      activityId = await insertTask(step.channel === "phone" ? "call" : "task", step.task_title ?? "Việc chăm sóc", `Việc tạo từ chuỗi "${s.name}" (bước ${step.step_no}). Không tự liên hệ khách; kiểm tra lại quyền liên hệ trước khi gọi.`);
      status = "manual_task";
      reason = "Tạo việc nội bộ, không tự liên hệ khách";
    }
    await q.query("UPDATE sequence_step_runs SET status = $2, reason = $3, message_id = $4, activity_id = $5 WHERE id = $1", [runId, status, reason, messageId, activityId]);
    await advance();
    await audit("sequence.step_run", `Chuỗi "${s.name}" bước ${step.step_no}: ${RUN_STATUS_LABEL[status] ?? status}`, { step_no: step.step_no, status, message_id: messageId, activity_id: activityId }, reason);
    await writeOutbox(q, { tenant_id: tenantId, aggregate_type: "sequence_enrollment", aggregate_id: e.id, aggregate_version: Number(e.version) + 1, type: "SequenceStepRun", payload: { enrollment_id: e.id, sequence_id: s.id, step_no: step.step_no, status, message_id: messageId, activity_id: activityId }, correlation_id: `trc_seq_${e.id}`, actor_ref: "system", at: now });
    if (status === "manual_task" && ownerForTask) await notify(q, { tenant_id: tenantId, member_ids: [ownerForTask], kind: "sequence_task", title: `Việc từ chuỗi chăm sóc: ${cust.display_name}`, body: reason, link: activityId ? `/activities?id=${activityId}` : `/sequences?id=${s.id}`, object_type: "activity", object_id: activityId, skip_actor: false, at: now });
    return { enrollment_id: e.id, step_no: step.step_no, status, reason, notify_ids: recipients, thread_id: threadId, activity_id: activityId };
  });
  if (res && res.notify_ids.length) {
    const ev = res.thread_id ? "inbox.updated" : res.activity_id ? "activity.updated" : "badge.changed";
    realtime.publish(tenantId, res.notify_ids, { type: ev, data: { id: res.thread_id ?? res.activity_id ?? res.enrollment_id }, at: now });
  }
  return res;
}

/** Nhắc lịch: thông báo người phụ trách/người tham gia trước giờ hẹn theo reminder_minutes (chống lặp theo dedupe). */
async function runReminders(deps: Pick<RuntimeDeps, "db" | "clock">, tenantId: string) {
  const now = deps.clock.nowIso();
  await deps.db.tenantTx(tenantId, async (q) => {
    const rows = (await q.query<any>("SELECT id, subject, owner_id, participant_ids, start_at FROM activities WHERE status = 'planned' AND reminder_minutes IS NOT NULL AND start_at > $1 AND start_at - make_interval(mins => reminder_minutes) <= $1 LIMIT 100", [now])).rows;
    for (const r of rows) {
      await notify(q, { tenant_id: tenantId, member_ids: [r.owner_id, ...(r.participant_ids ?? [])], kind: "activity_reminder", title: `Sắp đến giờ: ${r.subject}`, link: `/activities?id=${r.id}`, object_type: "activity", object_id: r.id, dedupe_key: `activity_reminder:${r.id}:${new Date(r.start_at).toISOString()}`, skip_actor: false, at: now });
    }
  });
}

export async function runSequenceTick(deps: Pick<RuntimeDeps, "db" | "clock" | "log">, opts: { tenantId?: string; sequenceId?: string } = {}): Promise<StepOutcome[]> {
  const tenants = opts.tenantId ? [{ id: opts.tenantId }] : (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active' ORDER BY id")).rows;
  const out: StepOutcome[] = [];
  for (const t of tenants) {
    const now = deps.clock.nowIso();
    const params: unknown[] = [now];
    let sql = "SELECT e.id FROM sequence_enrollments e JOIN care_sequences s ON s.id = e.sequence_id WHERE e.status = 'active' AND s.status = 'active' AND e.next_run_at IS NOT NULL AND e.next_run_at <= $1";
    if (opts.sequenceId) { params.push(opts.sequenceId); sql += ` AND s.id = $${params.length}`; }
    const due = await deps.db.tq<{ id: string }>(t.id, `${sql} ORDER BY e.next_run_at, e.id LIMIT 100`, params);
    for (const e of due) {
      try {
        const r = await runEnrollmentStep(deps, t.id, e.id);
        if (r) out.push(r);
      } catch (err) {
        deps.log?.("Chạy bước chuỗi chăm sóc lỗi", { enrollment_id: e.id, error: (err as Error).message });
      }
    }
    if (!opts.sequenceId) {
      try { await runReminders(deps, t.id); } catch (err) { deps.log?.("Nhắc lịch lỗi", { error: (err as Error).message }); }
    }
  }
  return out;
}

// ---------------------------------------------------------------- phê duyệt

const sequenceApproval = {
  async check(q: Queryable, req: ApprovalRow) {
    const s = (await q.query<any>("SELECT * FROM care_sequences WHERE id = $1", [req.object_id])).rows[0];
    if (!s || s.status !== "pending_approval" || Number(s.version) !== Number(req.entity_version) || sequenceHash(s) !== req.content_hash) throw new DomainError("APPROVAL_STALE", "Chuỗi đã thay đổi sau khi gửi duyệt. Tải lại phiên bản hiện hành.");
  },
  async author(q: Queryable, req: ApprovalRow) {
    return (await q.query<{ owner_id: string }>("SELECT owner_id FROM care_sequences WHERE id = $1", [req.object_id])).rows[0]?.owner_id ?? null;
  },
  async apply(q: Queryable, req: ApprovalRow, decision: "approved" | "rejected" | "changes_requested", actor: { member_id: string; now: string; trace_id: string; reason: string | null }) {
    if (decision === "approved") {
      const fr = (await q.query<{ reason: string }>("SELECT reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'sequence' AND scope_id = $1)) LIMIT 1", [req.object_id])).rows[0];
      if (fr) throw new DomainError("AUTOMATION_FROZEN", `Tự động hoá đang dừng: ${fr.reason}. Không bật chuỗi.`);
      await q.query("UPDATE care_sequences SET status = 'active', approved_at = $2, approver_id = $3, updated_at = $2, version = version + 1 WHERE id = $1 AND status = 'pending_approval'", [req.object_id, actor.now, actor.member_id]);
    } else {
      await q.query("UPDATE care_sequences SET status = 'draft', approver_id = $3, updated_at = $2, version = version + 1 WHERE id = $1 AND status = 'pending_approval'", [req.object_id, actor.now, actor.member_id]);
    }
    await writeOutbox(q, { tenant_id: req.tenant_id, aggregate_type: "care_sequence", aggregate_id: req.object_id, aggregate_version: Number(req.entity_version) + 1, type: decision === "approved" ? "SequenceApproved" : "SequenceReturned", payload: { sequence_id: req.object_id, approval_id: req.id, decision }, correlation_id: actor.trace_id, actor_ref: actor.member_id, at: actor.now });
  },
  link(req: ApprovalRow) {
    return `/sequences?id=${req.object_id}`;
  }
};

// ---------------------------------------------------------------- routes

export async function registerSequences(app: FastifyInstance, deps: ServerDeps) {
  registerApprovalHandler("sequence", sequenceApproval);

  app.get("/api/v1/sequences", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("sequence.manage", "sequence.approve", "inbox.read", "inbox.bulk_send");
    const rows = await ctx.q("SELECT * FROM care_sequences ORDER BY (status = 'active') DESC, updated_at DESC");
    const ep: unknown[] = [rows.map((r: any) => r.id)];
    const counts = rows.length ? await ctx.q<{ sequence_id: string; status: string; n: number }>(`SELECT e.sequence_id, e.status, count(*)::int AS n FROM sequence_enrollments e JOIN customers c ON c.id = e.customer_id WHERE e.sequence_id = ANY($1) AND ${customerVisibilitySql(ctx, "c", ep)} GROUP BY e.sequence_id, e.status`, ep) : [];
    const pend = rows.length ? await ctx.q("SELECT object_id, id, requested_by FROM approval_requests WHERE object_type = 'sequence' AND status = 'pending' AND object_id = ANY($1)", [rows.map((r: any) => r.id)]) : [];
    const members = await membersLite(ctx, rows.map((r: any) => r.owner_id));
    const items = rows.map((s: any) => {
      const c = counts.filter((x) => x.sequence_id === s.id);
      const n = (st: string) => c.find((x) => x.status === st)?.n ?? 0;
      return { id: s.id, name: s.name, purpose: s.purpose, purpose_label: PURPOSE_LABEL[s.purpose] ?? s.purpose, status: s.status, status_label: SEQ_STATUS_LABEL[s.status] ?? s.status, steps: parseJson<Step[]>(s.steps, []).length, daily_quota: Number(s.daily_quota), owner: lite(members, s.owner_id), counts: { active: n("active"), completed: n("completed"), stopped: n("stopped") }, pending_approval_id: pend.find((p: any) => p.object_id === s.id)?.id ?? null, updated_at: iso(s.updated_at), version: Number(s.version) };
    });
    return sendOk(reply, { items, can_create: ctx.has("sequence.manage") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/sequences/options", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("sequence.manage", "sequence.approve", "inbox.read", "inbox.bulk_send");
    const templates = await ctx.q("SELECT id, name, channel, purpose, body FROM message_templates WHERE active ORDER BY name");
    const sp: unknown[] = [ctx.member.id, ctx.teamIds];
    const segments = await ctx.q(`SELECT id, name, kind, match_count FROM customer_segments WHERE ${ctx.scope === "tenant" ? "TRUE" : "visibility = 'tenant' OR owner_id = $1 OR (visibility = 'team' AND team_id = ANY($2))"} ORDER BY name`, ctx.scope === "tenant" ? [] : sp);
    const connectors = { email: await connectorFor(ctx, "email"), zalo: await connectorFor(ctx, "zalo"), sms: await connectorFor(ctx, "sms") };
    return sendOk(reply, { templates: templates.map((t: any) => ({ ...t, purpose_label: PURPOSE_LABEL[t.purpose], channel_label: CHANNEL_LABEL[t.channel] })), segments, connectors, purposes: PURPOSE_LABEL, channels: CHANNEL_LABEL }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/sequences/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    return sendOk(reply, await sequenceDetail(ctx, id), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Xem trước nhóm khách (phân khúc hoặc danh sách) với số hợp lệ/không hợp lệ + lý do. Không ghi. */
  app.get("/api/v1/sequences/:id/audience", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { customer_ids } = z.object({ customer_ids: z.string().max(4000).optional() }).parse(req.query ?? {});
    const s = await loadSequence(ctx, id);
    const ids = customer_ids ? [...new Set(customer_ids.split(",").map((x) => x.trim()).filter(Boolean))].slice(0, 200) : await segmentCustomerIds(ctx, s.segment_id);
    const cands = await evaluateCandidates(ctx, s, ids);
    const visible = cands.filter((c) => c.name !== null);
    return sendOk(reply, { source: customer_ids ? "list" : s.segment_id ? "segment" : "none", valid: visible.filter((c) => c.valid), invalid: visible.filter((c) => !c.valid), out_of_scope: cands.length - visible.length, counts: { valid: visible.filter((c) => c.valid).length, invalid: cands.length - visible.filter((c) => c.valid).length } }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/sequences", async (req, reply) =>
    withIdempotency(req, reply, "POST /sequences", async () => {
      const ctx = req.ctx;
      ctx.require("sequence.manage");
      const b = zCreate.parse(req.body ?? {});
      const steps = await validateSteps(ctx, b.steps, b.purpose);
      await validateSegment(ctx, b.segment_id);
      const id = newId("seq");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO care_sequences (id, tenant_id, name, segment_id, purpose, status, steps, stop_rules, daily_quota, owner_id, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10,$10,1)", [id, ctx.tenant.id, b.name, b.segment_id ?? null, b.purpose, JSON.stringify(steps), JSON.stringify(normRules(b.stop_rules)), b.daily_quota, ctx.member.id, now]);
        await ctx.audit(q, { action: "sequence.create", object_type: "care_sequence", object_id: id, summary: `Tạo chuỗi chăm sóc: ${b.name}`, after: { steps: steps.length, purpose: b.purpose, daily_quota: b.daily_quota } });
      });
      return { status: 201, body: { data: await sequenceDetail(ctx, id), meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/sequences/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /sequences/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = zPatch.parse(req.body ?? {});
      const s = await loadSequence(ctx, id);
      if (!(await editableBy(ctx, s))) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền sửa chuỗi này");
      assertVersion(s.version, b.expected_version, "Chuỗi chăm sóc");
      if (!["draft", "pending_approval"].includes(s.status)) throw new DomainError("CONFLICT", "Chuỗi đã duyệt không sửa trực tiếp. Tạo bản sao để sửa và gửi duyệt lại.");
      const purpose = b.purpose ?? s.purpose;
      const steps = b.steps ? await validateSteps(ctx, b.steps, purpose) : await validateSteps(ctx, parseJson<Step[]>(s.steps, []), purpose);
      if (b.segment_id !== undefined) await validateSegment(ctx, b.segment_id);
      const now = ctx.nowIso();
      const ok = await ctx.tx(async (q) => {
        const r = await q.query(
          "UPDATE care_sequences SET name = $3, purpose = $4, segment_id = $5, steps = $6, stop_rules = $7, daily_quota = $8, status = 'draft', submitted_at = CASE WHEN status = 'pending_approval' THEN NULL ELSE submitted_at END, updated_at = $9, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version",
          [id, b.expected_version, b.name ?? s.name, purpose, b.segment_id !== undefined ? b.segment_id : s.segment_id, JSON.stringify(steps), JSON.stringify(normRules(b.stop_rules ?? s.stop_rules)), b.daily_quota ?? s.daily_quota, now]
        );
        if (!r.rows.length) return false;
        if (s.status === "pending_approval") await invalidatePendingApprovals(q, { object_type: "sequence", object_ids: [id] }, "Chuỗi đã được sửa sau khi gửi duyệt", now);
        await ctx.audit(q, { action: "sequence.update", object_type: "care_sequence", object_id: id, summary: `Sửa chuỗi chăm sóc: ${b.name ?? s.name}`, before: { status: s.status, version: s.version }, after: { status: "draft", fields: Object.keys(b).filter((k) => k !== "expected_version") } });
        return true;
      });
      if (!ok) assertVersion(-1, b.expected_version, "Chuỗi chăm sóc");
      return { status: 200, body: { data: await sequenceDetail(ctx, id), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/sequences/:id/duplicate", async (req, reply) =>
    withIdempotency(req, reply, "POST /sequences/:id/duplicate", async () => {
      const ctx = req.ctx;
      ctx.require("sequence.manage");
      const { id } = req.params as { id: string };
      const s = await loadSequence(ctx, id);
      const nid = newId("seq");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO care_sequences (id, tenant_id, name, segment_id, purpose, status, steps, stop_rules, daily_quota, owner_id, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10,$10,1)", [nid, ctx.tenant.id, `${s.name} (bản sao)`.slice(0, 150), s.segment_id, s.purpose, JSON.stringify(parseJson(s.steps, [])), JSON.stringify(normRules(s.stop_rules)), s.daily_quota, ctx.member.id, now]);
        await ctx.audit(q, { action: "sequence.duplicate", object_type: "care_sequence", object_id: nid, summary: `Tạo bản sao từ chuỗi ${s.name}`, after: { from: id } });
      });
      return { status: 201, body: { data: await sequenceDetail(ctx, nid), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/sequences/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /sequences/:id/submit", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int(), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const s = await loadSequence(ctx, id);
      if (!(await editableBy(ctx, s))) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền gửi duyệt chuỗi này");
      assertVersion(s.version, b.expected_version, "Chuỗi chăm sóc");
      assertTransition("sequence", s.status, "pending_approval");
      await validateSteps(ctx, parseJson<Step[]>(s.steps, []), s.purpose);
      const owner = (await ctx.q<{ team_id: string | null }>("SELECT team_id FROM members WHERE id = $1", [s.owner_id]))[0];
      const now = ctx.nowIso();
      const steps = parseJson<Step[]>(s.steps, []);
      await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>("UPDATE care_sequences SET status = 'pending_approval', submitted_at = $3, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING version", [id, b.expected_version, now]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Chuỗi đã thay đổi", { currentVersion: Number(s.version) });
        const after = { ...(s as any), version: r.rows[0].version };
        await invalidatePendingApprovals(q, { object_type: "sequence", object_ids: [id] }, "Gửi duyệt lại", now);
        const aprId = await createApprovalRequest(q, { tenant_id: ctx.tenant.id, member_id: ctx.member.id, now, trace_id: ctx.traceId }, {
          object_type: "sequence", object_id: id, entity_version: Number(r.rows[0].version), content_hash: sequenceHash(after), tier: "sales_director", title: `Duyệt chuỗi chăm sóc: ${s.name}`,
          summary: { name: s.name, purpose: s.purpose, steps: steps.length, channels: [...new Set(steps.map((x) => x.channel))], daily_quota: Number(s.daily_quota), segment_id: s.segment_id }, reason: b.note ?? null, team_id: owner?.team_id ?? null
        });
        const apr = (await q.query<{ approver_member_ids: string[] }>("SELECT approver_member_ids FROM approval_requests WHERE id = $1", [aprId])).rows[0];
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: apr?.approver_member_ids ?? [], kind: "approval_requested", title: `Chờ duyệt chuỗi chăm sóc: ${s.name}`, link: `/sequences?id=${id}`, object_type: "care_sequence", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `approval_requested:${aprId}`, at: now });
        await ctx.audit(q, { action: "sequence.submit", object_type: "care_sequence", object_id: id, summary: `Gửi duyệt chuỗi: ${s.name}`, reason: b.note ?? null, after: { approval_id: aprId } });
      });
      ctx.emit({ to: [ctx.member.id], type: "approval.updated", data: { object_type: "sequence", id } });
      return { status: 200, body: { data: await sequenceDetail(ctx, id), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Quyết định duyệt (người soạn/đề nghị không tự duyệt; chỉ quyết định đầu tiên hợp lệ; nội dung đổi → APPROVAL_STALE). */
  app.post("/api/v1/sequences/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /sequences/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("sequence.approve");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ decision: z.enum(["approved", "rejected", "changes_requested"]), reason: z.string().trim().max(500).nullable().optional(), expected_version: z.number().int().optional() }).parse(req.body ?? {});
      if (b.decision !== "approved" && !b.reason) throw new DomainError("VALIDATION_FAILED", "Từ chối hoặc yêu cầu sửa cần lý do", { fieldErrors: { reason: "Bắt buộc" } });
      const s = await loadSequence(ctx, id);
      const apr = (await ctx.q<any>("SELECT * FROM approval_requests WHERE object_type = 'sequence' AND object_id = $1 ORDER BY requested_at DESC LIMIT 1", [id]))[0];
      if (!apr) throw new DomainError("CONFLICT", "Chuỗi chưa được gửi duyệt");
      if (apr.status !== "pending") throw new DomainError(apr.status === "invalidated" ? "APPROVAL_STALE" : "ALREADY_DECIDED");
      if (apr.requested_by === ctx.member.id || s.owner_id === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION");
      if (!(apr.approver_member_ids ?? []).includes(ctx.member.id)) throw new DomainError("SCOPE_DENIED", "Bạn không nằm trong danh sách người duyệt yêu cầu này");
      if (b.expected_version !== undefined) assertVersion(apr.version, b.expected_version, "Yêu cầu duyệt");
      if (b.decision === "approved") {
        const fr = await isFrozen(ctx, { sequence_id: id });
        if (fr.frozen) throw new DomainError("AUTOMATION_FROZEN", `Tự động hoá đang dừng: ${fr.reason}`);
      }
      const handler = approvalHandler("sequence") ?? sequenceApproval;
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const r = await q.query<ApprovalRow>("UPDATE approval_requests SET status = $2, decided_by = $3, decided_at = $4, decision_reason = $5, version = version + 1 WHERE id = $1 AND status = 'pending' AND version = $6 RETURNING *", [apr.id, b.decision, ctx.member.id, now, b.reason ?? null, apr.version]);
        if (!r.rows.length) throw new DomainError("ALREADY_DECIDED");
        await handler.check(q, apr as ApprovalRow);
        await q.query("INSERT INTO approval_decisions (id, tenant_id, request_id, decision, reason, entity_version, content_hash, decided_by, decided_at, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'accepted')", [newId("apd"), ctx.tenant.id, apr.id, b.decision, b.reason ?? null, apr.entity_version, apr.content_hash, ctx.member.id, now]);
        await handler.apply(q, apr as ApprovalRow, b.decision, { member_id: ctx.member.id, now, trace_id: ctx.traceId, reason: b.reason ?? null });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [apr.requested_by, s.owner_id], kind: "approval_decided", title: `${b.decision === "approved" ? "Đã duyệt" : b.decision === "rejected" ? "Từ chối" : "Yêu cầu sửa"} chuỗi: ${s.name}`, body: b.reason ?? null, link: `/sequences?id=${id}`, object_type: "care_sequence", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `approval_decided:${apr.id}`, at: now });
        await ctx.audit(q, { action: `sequence.${b.decision}`, object_type: "care_sequence", object_id: id, summary: `Quyết định duyệt chuỗi: ${b.decision}`, reason: b.reason ?? null, after: { approval_id: apr.id, entity_version: apr.entity_version } });
      });
      ctx.emit({ to: [apr.requested_by, s.owner_id, ctx.member.id], type: "approval.updated", data: { id: apr.id, object_type: "sequence" } });
      ctx.emit({ to: [ctx.member.id], type: "badge.changed", data: {} });
      return { status: 200, body: { data: await sequenceDetail(ctx, id), meta: ctx.meta() } };
    }, { required: true })
  );

  const transition = (path: string, to: "active" | "paused" | "stopped") =>
    app.post(`/api/v1/sequences/:id/${path}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /sequences/:id/${path}`, async () => {
        const ctx = req.ctx;
        if (!canManage(ctx)) throw new DomainError("SCOPE_DENIED", "Cần quyền quản lý chuỗi hoặc gửi hàng loạt");
        const { id } = req.params as { id: string };
        const b = z.strictObject({ expected_version: z.number().int(), reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
        const s = await loadSequence(ctx, id);
        assertVersion(s.version, b.expected_version, "Chuỗi chăm sóc");
        assertTransition("sequence", s.status, to);
        if (to === "active") {
          if (!s.approved_at) throw new DomainError("VALIDATION_FAILED", "Chuỗi cần được duyệt trước khi bật", { fieldErrors: { status: "Chưa duyệt" } });
          const fr = await isFrozen(ctx, { sequence_id: id });
          if (fr.frozen) throw new DomainError("AUTOMATION_FROZEN", `Tự động hoá đang dừng: ${fr.reason}`, { context: { freeze_id: fr.freeze_id } });
        }
        if (to === "stopped" && !b.reason) throw new DomainError("VALIDATION_FAILED", "Dừng chuỗi cần lý do", { fieldErrors: { reason: "Bắt buộc" } });
        const now = ctx.nowIso();
        await ctx.tx(async (q) => {
          const r = await q.query("UPDATE care_sequences SET status = $3, stopped_reason = CASE WHEN $3 = 'stopped' THEN $4 ELSE stopped_reason END, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, b.expected_version, to, b.reason ?? null, now]);
          if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Chuỗi đã thay đổi", { currentVersion: Number(s.version) });
          if (to === "stopped") await q.query("UPDATE sequence_enrollments SET status = 'stopped', stop_reason = $2, stopped_at = $3, next_run_at = NULL, version = version + 1 WHERE sequence_id = $1 AND status = 'active'", [id, `Chuỗi đã dừng: ${b.reason}`, now]);
          await ctx.audit(q, { action: `sequence.${path}`, object_type: "care_sequence", object_id: id, summary: `${to === "active" ? "Bật" : to === "paused" ? "Tạm dừng" : "Dừng"} chuỗi: ${s.name}`, reason: b.reason ?? null, before: { status: s.status }, after: { status: to } });
          await ctx.outbox(q, { aggregate_type: "care_sequence", aggregate_id: id, aggregate_version: r.rows[0].version, type: to === "active" ? "SequenceActivated" : to === "paused" ? "SequencePaused" : "SequenceStopped", payload: { sequence_id: id } });
        });
        return { status: 200, body: { data: await sequenceDetail(ctx, id), meta: ctx.meta() } };
      }, { required: true })
    );
  transition("activate", "active");
  transition("pause", "paused");
  transition("stop", "stopped");

  /** Ghi danh khách (danh sách hoặc phân khúc). preview=true chỉ xem trước hợp lệ/không hợp lệ + lý do. */
  app.post("/api/v1/sequences/:id/enroll", async (req, reply) =>
    withIdempotency(req, reply, "POST /sequences/:id/enroll", async () => {
      const ctx = req.ctx;
      if (!canManage(ctx)) throw new DomainError("SCOPE_DENIED", "Cần quyền quản lý chuỗi hoặc gửi hàng loạt");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ customer_ids: z.array(zId).max(200).optional(), from_segment: z.boolean().optional(), preview: z.boolean().optional() }).parse(req.body ?? {});
      const s = await loadSequence(ctx, id);
      if (s.status === "stopped") throw new DomainError("CONFLICT", "Chuỗi đã dừng, không ghi danh thêm");
      const ids = [...new Set([...(b.customer_ids ?? []), ...(b.from_segment ? await segmentCustomerIds(ctx, s.segment_id) : [])])];
      if (!ids.length) throw new DomainError("VALIDATION_FAILED", "Chưa chọn khách để ghi danh", { fieldErrors: { customer_ids: "Bắt buộc" } });
      const cands = await evaluateCandidates(ctx, s, ids);
      const valid = cands.filter((c) => c.valid);
      const invalid = cands.filter((c) => !c.valid).map((c) => (c.name === null ? { ...c, customer_id: "" } : c));
      if (b.preview) return { status: 200, body: { data: { preview: true, valid, invalid, counts: { valid: valid.length, invalid: invalid.length } }, meta: ctx.meta() } };
      const steps = parseJson<Step[]>(s.steps, []);
      const first = steps.find((x) => x.step_no === 1);
      const now = ctx.nowIso();
      const created: string[] = [];
      await ctx.tx(async (q) => {
        for (const c of valid) {
          const eid = newId("enr");
          const r = await q.query("INSERT INTO sequence_enrollments (id, tenant_id, sequence_id, customer_id, contact_id, opportunity_id, owner_id_at_enroll, current_step, status, next_run_at, enrolled_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,1,'active',$8,$9,1) ON CONFLICT (sequence_id, customer_id) DO NOTHING RETURNING id", [eid, ctx.tenant.id, id, c.customer_id, c.contact_id, c.opportunity_id, c.owner_id, addHours(now, first?.wait_hours ?? 0), now]);
          if (r.rows.length) created.push(eid);
        }
        await ctx.audit(q, { action: "sequence.enroll", object_type: "care_sequence", object_id: id, summary: `Ghi danh ${created.length} khách vào chuỗi ${s.name}`, after: { enrolled: created.length, invalid: invalid.length } });
      });
      return { status: 200, body: { data: { preview: false, enrolled: created.length, valid, invalid, counts: { valid: valid.length, invalid: invalid.length }, sequence: await sequenceDetail(ctx, id) }, meta: ctx.meta({ warnings: s.status !== "active" ? ["Chuỗi chưa chạy: khách sẽ bắt đầu khi chuỗi được duyệt và bật."] : [] }) } };
    }, { required: true })
  );

  app.post("/api/v1/sequences/:id/enrollments/:eid/stop", async (req, reply) =>
    withIdempotency(req, reply, "POST /sequences/:id/enrollments/:eid/stop", async () => {
      const ctx = req.ctx;
      if (!canManage(ctx)) throw new DomainError("SCOPE_DENIED", "Cần quyền quản lý chuỗi hoặc gửi hàng loạt");
      const { id, eid } = req.params as { id: string; eid: string };
      const b = z.strictObject({ reason: z.string().trim().min(3).max(500) }).parse(req.body ?? {});
      await loadSequence(ctx, id);
      const ep: unknown[] = [eid, id];
      const e = (await ctx.q(`SELECT e.* FROM sequence_enrollments e JOIN customers c ON c.id = e.customer_id WHERE e.id = $1 AND e.sequence_id = $2 AND ${customerVisibilitySql(ctx, "c", ep)}`, ep))[0];
      if (!e) throw new DomainError("NOT_FOUND");
      if (e.status !== "active") throw new DomainError("CONFLICT", "Khách không còn trong trạng thái chờ bước");
      await ctx.tx(async (q) => {
        await q.query("UPDATE sequence_enrollments SET status = 'stopped', stop_reason = $2, stopped_at = $3, next_run_at = NULL, version = version + 1 WHERE id = $1 AND status = 'active'", [eid, `Dừng thủ công: ${b.reason}`, ctx.nowIso()]);
        await ctx.audit(q, { action: "sequence.enrollment_stop", object_type: "sequence_enrollment", object_id: eid, summary: "Dừng chuỗi cho một khách", reason: b.reason });
      });
      return { status: 200, body: { data: await sequenceDetail(ctx, id), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Chạy ngay các bước đến hạn của chuỗi (cùng logic scheduler; mỗi bước vẫn kiểm tra lại trước khi gửi). */
  app.post("/api/v1/sequences/:id/run-due", async (req, reply) =>
    withIdempotency(req, reply, "POST /sequences/:id/run-due", async () => {
      const ctx = req.ctx;
      if (!canManage(ctx)) throw new DomainError("SCOPE_DENIED", "Cần quyền quản lý chuỗi hoặc gửi hàng loạt");
      const { id } = req.params as { id: string };
      const s = await loadSequence(ctx, id);
      if (s.status !== "active") throw new DomainError("CONFLICT", "Chuỗi chưa chạy");
      await (async () => { const fr = await isFrozen(ctx, { sequence_id: id }); if (fr.frozen) throw new DomainError("AUTOMATION_FROZEN", `Tự động hoá đang dừng: ${fr.reason}`); })();
      const results = await runSequenceTick({ db: deps.db, clock: deps.clock }, { tenantId: ctx.tenant.id, sequenceId: id });
      return { status: 200, body: { data: { results: results.map((r) => ({ enrollment_id: r.enrollment_id, step_no: r.step_no, status: r.status, reason: r.reason })), sequence: await sequenceDetail(ctx, id) }, meta: ctx.meta() } };
    }, { required: true })
  );
}
