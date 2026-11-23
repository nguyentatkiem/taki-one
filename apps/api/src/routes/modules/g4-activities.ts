/**
 * M15/M37 Lịch hẹn và hoạt động (đặc tả mục 10, M15, M37; AC25). Hợp đồng "G4 → hoạt động" trong docs/DEV_GUIDE.md.
 * - Danh sách theo ngày/tuần: lưu UTC + timezone IANA, hiển thị theo múi giờ người xem; chỉ bản ghi đọc được (activityVisibilitySql).
 * - Tạo: kiểm quyền bản ghi liên kết + trùng lịch người tham gia → 409 CONFLICT (context.conflicts) trừ khi confirm_conflict.
 * - Đổi lịch/huỷ cập nhật CÙNG event_id (không tạo lịch trùng), giữ lịch sử ở audit; Workspace chưa kết nối → "not_connected", không gửi ra ngoài.
 * - Hoàn thành: kết quả phù hợp loại; cuộc gọi cập nhật leads.first_attempt_at/first_connected_at (không kết nối = nỗ lực);
 *   KHÔNG tự đổi trạng thái/giai đoạn cơ hội. Lưu có expected_version (AC25: máy chủ kiểm version trước khi ghi).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { assertTransition, fold, localParts, localToUtc, newId } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { activityVisibilitySql, requireCustomer, requireLead, requireOpportunity } from "../../lib/access";
import { assertVersion, lite, membersLite, type MemberLite } from "../../lib/common";
import { membersOnLeave } from "../../lib/crm";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import type { ServerDeps } from "../../server";
import {
  ACTIVITY_KINDS, KIND_LABEL, OUTCOMES, STATUS_LABEL, WS_LABEL, customersOfContact, isConnected, isValidTz, loadRefs, localOf, qOf, refOf, requireActivity, workspaceState, zIsoRefine, type ActivityKind, type Refs
} from "./g4-shared";

const zIso = z.string().max(40).refine(zIsoRefine, "Thời điểm không hợp lệ (ISO 8601)");
const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");
const zId = z.string().min(1).max(80);

export const zNewActivity = z.strictObject({
  kind: z.enum(ACTIVITY_KINDS),
  subject: z.string().trim().min(1, "Bắt buộc").max(200),
  body: z.string().max(5000).nullable().optional(),
  customer_id: zId.nullable().optional(),
  contact_id: zId.nullable().optional(),
  opportunity_id: zId.nullable().optional(),
  lead_id: zId.nullable().optional(),
  owner_id: zId.optional(),
  start_at: zIso.nullable().optional(),
  end_at: zIso.nullable().optional(),
  due_at: zIso.nullable().optional(),
  timezone: z.string().max(64).optional(),
  participant_ids: z.array(zId).max(20).optional(),
  external_attendees: z.array(z.strictObject({ name: z.string().trim().min(1).max(120), email: z.string().max(200).nullable().optional() })).max(20).optional(),
  reminder_minutes: z.number().int().min(0).max(10080).nullable().optional(),
  location: z.string().max(200).nullable().optional(),
  is_private: z.boolean().optional(),
  confirm_conflict: z.boolean().optional()
});
export type NewActivity = z.infer<typeof zNewActivity>;

const zComplete = z.strictObject({
  outcome: z.string().min(1).max(40),
  outcome_note: z.string().max(5000).nullable().optional(),
  next_step: z.string().trim().max(300).nullable().optional(),
  next_step_due_at: zIso.nullable().optional(),
  duration_minutes: z.number().int().min(0).max(600).nullable().optional(),
  create_follow_up: z.boolean().optional(),
  expected_version: z.number().int()
});

const zReschedule = z.strictObject({
  start_at: zIso.nullable().optional(),
  end_at: zIso.nullable().optional(),
  due_at: zIso.nullable().optional(),
  timezone: z.string().max(64).optional(),
  reason: z.string().trim().max(500).nullable().optional(),
  confirm_conflict: z.boolean().optional(),
  expected_version: z.number().int()
});

const zCancel = z.strictObject({ reason: z.string().trim().min(3, "Cần ghi lý do huỷ").max(500), expected_version: z.number().int() });

const zPatch = z.strictObject({
  subject: z.string().trim().min(1).max(200).optional(),
  body: z.string().max(5000).nullable().optional(),
  location: z.string().max(200).nullable().optional(),
  reminder_minutes: z.number().int().min(0).max(10080).nullable().optional(),
  is_private: z.boolean().optional(),
  participant_ids: z.array(zId).max(20).optional(),
  outcome_note: z.string().max(5000).nullable().optional(),
  next_step: z.string().trim().max(300).nullable().optional(),
  next_step_due_at: zIso.nullable().optional(),
  expected_version: z.number().int()
});

// ---------------------------------------------------------------- tiện ích

function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

function mondayOf(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((dow + 6) % 7));
}

function parseJson<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
}

export function serializeActivity(ctx: Ctx, r: Record<string, any>, refs: Refs, members: Map<string, MemberLite>, tz: string, editable: boolean) {
  const kind = r.kind as ActivityKind;
  const start = iso(r.start_at);
  const end = iso(r.end_at);
  const due = iso(r.due_at);
  const transcriptAllowed = Boolean(r.recording_allowed && r.recording_ref);
  const transcript = transcriptAllowed ? parseJson<any[] | null>(r.transcript, null) : null;
  const ai = parseJson<Record<string, any> | null>(r.ai_summary_draft, null);
  const when = start ?? due;
  return {
    id: r.id,
    kind,
    kind_label: KIND_LABEL[kind] ?? kind,
    subject: r.subject,
    body: r.body ?? null,
    status: r.status,
    status_label: STATUS_LABEL[r.status] ?? r.status,
    start_at: start,
    end_at: end,
    due_at: due,
    done_at: iso(r.done_at),
    timezone: r.timezone,
    duration_minutes: start && end ? Math.round((Date.parse(end) - Date.parse(start)) / 60_000) : null,
    local: { tz, start: localOf(when, tz), end: localOf(end, tz) },
    owner: lite(members, r.owner_id),
    participants: ((r.participant_ids ?? []) as string[]).map((id) => lite(members, id)).filter(Boolean),
    external_attendees: parseJson<{ name: string; email?: string | null }[]>(r.external_attendees, []),
    ...refOf(refs, r),
    location: r.location ?? null,
    reminder_minutes: r.reminder_minutes ?? null,
    outcome: r.outcome ?? null,
    outcome_label: r.outcome ? OUTCOMES[kind]?.[r.outcome] ?? r.outcome : null,
    connected: isConnected(kind, r.outcome),
    attempt_only: kind === "call" && r.status === "done" && !isConnected(kind, r.outcome),
    outcome_note: r.outcome_note ?? null,
    next_step: r.next_step ?? null,
    next_step_due_at: iso(r.next_step_due_at),
    event_id: r.event_id ?? null,
    workspace_event_id: r.workspace_event_id ?? null,
    workspace_sync_state: r.workspace_sync_state ?? null,
    workspace_sync_label: r.workspace_sync_state ? WS_LABEL[r.workspace_sync_state] ?? r.workspace_sync_state : null,
    cancel_reason: r.cancel_reason ?? null,
    is_private: Boolean(r.is_private),
    recording: { allowed: Boolean(r.recording_allowed), has_recording: transcriptAllowed, transcript_available: Boolean(transcript && transcript.length) },
    transcript,
    ai_summary: ai ? { ...ai, confirmed_at: iso(r.ai_summary_confirmed_at), confirmed_by: lite(members, r.ai_summary_confirmed_by) } : null,
    overdue: r.status === "planned" && Boolean(due ?? start) && Date.parse((due ?? start)!) < ctx.now().getTime(),
    source: r.source,
    source_ref: r.source_ref ?? null,
    created_by: lite(members, r.created_by),
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
    version: Number(r.version),
    can_edit: editable
  };
}

/** Quyền sửa rút gọn cho danh sách (chi tiết tính đủ ở requireActivity). */
async function editableFn(ctx: Ctx): Promise<(r: Record<string, any>) => boolean> {
  const teamMembers = ctx.scope === "team" && ctx.ledTeamIds.length ? new Set((await ctx.q<{ member_id: string }>("SELECT member_id FROM team_memberships WHERE team_id = ANY($1)", [ctx.ledTeamIds])).map((r) => r.member_id)) : new Set<string>();
  return (r) => {
    if (!ctx.has("activity.use")) return false;
    if (r.owner_id === ctx.member.id || r.created_by === ctx.member.id) return true;
    if (r.is_private) return false;
    return ctx.scope === "tenant" || teamMembers.has(r.owner_id);
  };
}

export async function serializeMany(ctx: Ctx, rows: Record<string, any>[], tz: string, editable?: (r: Record<string, any>) => boolean) {
  const refs = await loadRefs(ctx, rows);
  const members = await membersLite(ctx, rows.flatMap((r) => [r.owner_id, r.created_by, r.ai_summary_confirmed_by, ...((r.participant_ids ?? []) as string[])]));
  const ed = editable ?? (await editableFn(ctx));
  return rows.map((r) => serializeActivity(ctx, r, refs, members, tz, ed(r)));
}

export async function activityDetail(ctx: Ctx, id: string, tz?: string) {
  const { row, editable } = await requireActivity(ctx, id, "read");
  const zone = tz && isValidTz(tz) ? tz : ctx.member.timezone || ctx.tenant.timezone;
  const [item] = await serializeMany(ctx, [row], zone, () => editable);
  const history = await ctx.q("SELECT action, summary, reason, actor_name, actor_type, before_redacted, after_redacted, occurred_at FROM audit_events WHERE object_type = 'activity' AND object_id = $1 ORDER BY occurred_at", [id]);
  return { ...item, history: history.map((h: any) => ({ action: h.action, summary: h.summary, reason: h.reason, actor_name: h.actor_name, actor_type: h.actor_type, before: h.before_redacted, after: h.after_redacted, at: iso(h.occurred_at) })) };
}

// ---------------------------------------------------------------- trùng lịch

export interface Conflict { member_id: string; member_name: string; kind: "busy" | "leave"; activity_id: string | null; subject: string; start_at: string | null; end_at: string | null }

export async function findConflicts(ctx: Ctx, people: string[], start: string, end: string, excludeId: string | null, tz: string): Promise<Conflict[]> {
  if (!people.length) return [];
  const rows = await ctx.q<{ id: string; owner_id: string; participant_ids: string[]; start_at: Date; end_at: Date; subject: string }>(
    "SELECT a.id, a.owner_id, a.participant_ids, a.start_at, a.end_at, a.subject FROM activities a WHERE a.status = 'planned' AND a.start_at IS NOT NULL AND a.end_at IS NOT NULL AND a.start_at < $1 AND a.end_at > $2 AND (a.owner_id = ANY($3) OR a.participant_ids && $3::text[]) AND a.id <> $4 ORDER BY a.start_at",
    [end, start, people, excludeId ?? ""]
  );
  const vp: unknown[] = [rows.map((r) => r.id)];
  const visible = rows.length ? new Set((await ctx.q<{ id: string }>(`SELECT a.id FROM activities a WHERE a.id = ANY($1) AND ${activityVisibilitySql(ctx, "a", vp)}`, vp)).map((r) => r.id)) : new Set<string>();
  const members = await membersLite(ctx, people);
  const out: Conflict[] = [];
  for (const r of rows) {
    for (const p of people) {
      if (r.owner_id !== p && !(r.participant_ids ?? []).includes(p)) continue;
      const v = visible.has(r.id);
      out.push({ member_id: p, member_name: members.get(p)?.display_name ?? p, kind: "busy", activity_id: v ? r.id : null, subject: v ? r.subject : "Đã có lịch khác (không hiển thị chi tiết theo quyền)", start_at: iso(r.start_at), end_at: iso(r.end_at) });
    }
  }
  const day = localParts(start, tz).date;
  const leave = await membersOnLeave(qOf(ctx), people, day);
  for (const p of leave) out.push({ member_id: p, member_name: members.get(p)?.display_name ?? p, kind: "leave", activity_id: null, subject: "Đang nghỉ phép theo dữ liệu nhân sự", start_at: null, end_at: null });
  return out;
}

// ---------------------------------------------------------------- tạo hoạt động (dùng chung với /calls)

export interface PreparedActivity {
  id: string;
  kind: ActivityKind;
  subject: string;
  body: string | null;
  customer_id: string | null;
  contact_id: string | null;
  opportunity_id: string | null;
  lead_id: string | null;
  owner_id: string;
  participant_ids: string[];
  external_attendees: { name: string; email?: string | null }[];
  start_at: string | null;
  end_at: string | null;
  due_at: string | null;
  timezone: string;
  reminder_minutes: number | null;
  location: string | null;
  is_private: boolean;
  event_id: string | null;
  workspace_sync_state: string | null;
  conflicts: Conflict[];
}

/** Kiểm tra liên kết (quyền đọc bản ghi), người phụ trách, người tham gia, thời gian theo loại và trùng lịch. Gọi NGOÀI transaction. */
export async function prepareActivity(ctx: Ctx, b: NewActivity, opts: { forDone?: boolean } = {}): Promise<PreparedActivity> {
  const fe: Record<string, string> = {};
  let customerId = b.customer_id ?? null;
  if (b.opportunity_id) {
    const o = (await requireOpportunity(ctx, b.opportunity_id, "read")).row;
    if (customerId && customerId !== o.customer_id) fe.customer_id = "Không khớp khách hàng của cơ hội";
    customerId = o.customer_id;
  }
  if (b.lead_id) await requireLead(ctx, b.lead_id, "read");
  if (b.contact_id) {
    const custs = await customersOfContact(ctx, b.contact_id);
    if (!custs.length) fe.contact_id = "Liên hệ không thuộc khách hàng nào";
    else if (customerId && !custs.includes(customerId)) fe.contact_id = "Liên hệ không thuộc khách hàng đã chọn";
    else if (!customerId) customerId = custs[0];
  }
  if (customerId) await requireCustomer(ctx, customerId, "read");
  if (b.kind === "call" && !customerId && !b.lead_id) fe.lead_id = "Cuộc gọi cần gắn lead, khách hàng hoặc cơ hội";

  const ownerId = b.owner_id ?? ctx.member.id;
  if (ownerId !== ctx.member.id) {
    let allowed = ctx.scope === "tenant";
    if (!allowed && ctx.scope === "team" && ctx.ledTeamIds.length) allowed = (await ctx.q("SELECT 1 FROM team_memberships WHERE member_id = $1 AND team_id = ANY($2) LIMIT 1", [ownerId, ctx.ledTeamIds])).length > 0;
    if (!allowed) throw new DomainError("SCOPE_DENIED", "Chỉ trưởng nhóm (trong đội) hoặc giám đốc kinh doanh giao hoạt động cho người khác");
  }
  const people = [...new Set([ownerId, ...(b.participant_ids ?? [])])];
  const mrows = await ctx.q<{ id: string; status: string; kind: string }>("SELECT id, status, kind FROM members WHERE id = ANY($1)", [people]);
  const owner = mrows.find((m) => m.id === ownerId);
  if (!owner) fe.owner_id = "Người phụ trách không hợp lệ";
  else if (owner.status === "left" || owner.status === "locked") throw new DomainError("MEMBER_INACTIVE", "Người phụ trách đã nghỉ việc hoặc bị khoá");
  for (const p of b.participant_ids ?? []) {
    const m = mrows.find((x) => x.id === p);
    if (!m || m.status === "left" || m.status === "locked") fe.participant_ids = "Có người tham gia không hợp lệ, đã nghỉ việc hoặc bị khoá";
  }

  const tz = b.timezone ?? ctx.member.timezone ?? ctx.tenant.timezone;
  if (!isValidTz(tz)) fe.timezone = "Múi giờ IANA không hợp lệ";
  const start = b.start_at ? new Date(b.start_at).toISOString() : null;
  let end = b.end_at ? new Date(b.end_at).toISOString() : null;
  const due = b.due_at ? new Date(b.due_at).toISOString() : null;
  if (b.kind === "meeting") {
    if (!start) fe.start_at = "Cuộc hẹn cần thời điểm bắt đầu";
    if (!end) fe.end_at = "Cuộc hẹn cần thời điểm kết thúc";
  }
  if (b.kind === "call" && start && !end) end = new Date(Date.parse(start) + 15 * 60_000).toISOString();
  if (end && !start) fe.start_at = "Cần thời điểm bắt đầu";
  if (start && end) {
    const mins = (Date.parse(end) - Date.parse(start)) / 60_000;
    if (mins <= 0) fe.end_at = "Kết thúc phải sau bắt đầu";
    else if (mins > 24 * 60) fe.end_at = "Hoạt động dài quá 24 giờ";
  }
  if (!opts.forDone && b.kind !== "note" && !start && !due) fe.due_at = "Cần thời điểm thực hiện (lịch hoặc hạn)";
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Thông tin hoạt động chưa hợp lệ", { fieldErrors: fe });

  const id = newId("act");
  const scheduled = Boolean(start) && !opts.forDone;
  const ws = scheduled ? await workspaceState(ctx) : null;
  const conflicts = scheduled && start && end ? await findConflicts(ctx, people, start, end, null, tz) : [];
  if (conflicts.length && !b.confirm_conflict) {
    throw new DomainError("CONFLICT", `Trùng lịch: ${conflicts.map((c) => c.member_name).filter((v, i, a) => a.indexOf(v) === i).join(", ")} đã có lịch hoặc nghỉ trong khung giờ này. Xem lại trước khi xác nhận.`, { context: { conflicts } });
  }
  return {
    id, kind: b.kind, subject: b.subject.trim(), body: b.body ?? null, customer_id: customerId, contact_id: b.contact_id ?? null, opportunity_id: b.opportunity_id ?? null, lead_id: b.lead_id ?? null,
    owner_id: ownerId, participant_ids: (b.participant_ids ?? []).filter((p) => p !== ownerId), external_attendees: b.external_attendees ?? [],
    start_at: start, end_at: end, due_at: due, timezone: tz, reminder_minutes: b.reminder_minutes ?? null, location: b.location ?? null, is_private: Boolean(b.is_private),
    event_id: start ? `evt_${id.slice(4)}` : null,
    workspace_sync_state: start ? (ws && ws.calendar ? "pending" : "not_connected") : null,
    conflicts
  };
}

export async function insertActivity(q: Queryable, ctx: Ctx, p: PreparedActivity, done?: { outcome: string; outcome_note: string | null; next_step: string | null; next_step_due_at: string | null; done_at: string; recording_allowed?: boolean; recording_ref?: string | null }) {
  const now = ctx.nowIso();
  await q.query(
    `INSERT INTO activities (id, tenant_id, kind, subject, body, customer_id, contact_id, opportunity_id, lead_id, owner_id, participant_ids, external_attendees, status, due_at, start_at, end_at, timezone, location, reminder_minutes,
       done_at, outcome, outcome_note, next_step, next_step_due_at, event_id, workspace_sync_state, recording_allowed, recording_ref, is_private, source, created_by, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,'manual',$30,$31,$31,1)`,
    [p.id, ctx.tenant.id, p.kind, p.subject, p.body, p.customer_id, p.contact_id, p.opportunity_id, p.lead_id, p.owner_id, p.participant_ids, JSON.stringify(p.external_attendees),
      done ? "done" : p.kind === "note" ? "done" : "planned", p.due_at, p.start_at, p.end_at, p.timezone, p.location, p.reminder_minutes,
      done ? done.done_at : p.kind === "note" ? now : null, done ? done.outcome : p.kind === "note" ? "noted" : null, done?.outcome_note ?? null, done?.next_step ?? null, done?.next_step_due_at ?? null,
      done ? null : p.event_id, done ? null : p.workspace_sync_state, Boolean(done?.recording_allowed), done?.recording_ref ?? null, p.is_private, ctx.member.id, now]
  );
}

/** Tác dụng phụ khi một hoạt động hoàn thành: mốc liên hệ của lead (chỉ cuộc gọi), last_activity_at của cơ hội. KHÔNG đổi trạng thái cơ hội. */
export async function applyCompletionEffects(q: Queryable, a: { kind: string; outcome: string; lead_id: string | null; opportunity_id: string | null; at: string }) {
  if (a.kind === "call" && a.lead_id) {
    await q.query(
      "UPDATE leads SET first_attempt_at = COALESCE(first_attempt_at, $2), first_connected_at = CASE WHEN $3 THEN COALESCE(first_connected_at, $2) ELSE first_connected_at END WHERE id = $1",
      [a.lead_id, a.at, isConnected(a.kind, a.outcome)]
    );
  }
  if (a.opportunity_id) await q.query("UPDATE opportunities SET last_activity_at = GREATEST(COALESCE(last_activity_at, $2::timestamptz), $2::timestamptz) WHERE id = $1", [a.opportunity_id, a.at]);
}

function validateOutcome(kind: ActivityKind, outcome: string) {
  if (!OUTCOMES[kind]?.[outcome]) throw new DomainError("VALIDATION_FAILED", `Kết quả không phù hợp loại ${KIND_LABEL[kind].toLowerCase()}`, { fieldErrors: { outcome: `Chọn một trong: ${Object.values(OUTCOMES[kind]).join(", ")}` } });
}

export function validateNextStep(next: string | null | undefined, due: string | null | undefined) {
  if (next && next.trim() && !due) throw new DomainError("VALIDATION_FAILED", "Bước tiếp cần có hạn thực hiện", { fieldErrors: { next_step_due_at: "Bắt buộc khi có bước tiếp" } });
}

export async function insertFollowUp(q: Queryable, ctx: Ctx, src: { owner_id: string; customer_id: string | null; contact_id: string | null; opportunity_id: string | null; lead_id: string | null; timezone: string }, next: string, due: string): Promise<string> {
  const id = newId("act");
  const now = ctx.nowIso();
  await q.query(
    `INSERT INTO activities (id, tenant_id, kind, subject, customer_id, contact_id, opportunity_id, lead_id, owner_id, status, due_at, timezone, source, created_by, created_at, updated_at, version)
     VALUES ($1,$2,'task',$3,$4,$5,$6,$7,$8,'planned',$9,$10,'follow_up',$11,$12,$12,1)`,
    [id, ctx.tenant.id, next.slice(0, 200), src.customer_id, src.contact_id, src.opportunity_id, src.lead_id, src.owner_id, due, src.timezone, ctx.member.id, now]
  );
  return id;
}

async function audiences(ctx: Ctx, row: Record<string, any>) {
  return [...new Set([row.owner_id, ...((row.participant_ids ?? []) as string[]), ctx.member.id])];
}

// ---------------------------------------------------------------- routes

export async function registerActivities(app: FastifyInstance, _deps: ServerDeps) {
  /** Danh sách theo ngày/tuần/khoảng (múi giờ hiển thị = tz hoặc của người dùng). */
  app.get("/api/v1/activities", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("activity.use");
    const f = z.object({
      view: z.enum(["day", "week", "range"]).optional(), date: zDate.optional(), from: zDate.optional(), to: zDate.optional(), tz: z.string().max(64).optional(),
      participant: z.string().max(80).optional(), kind: z.string().max(100).optional(), status: z.enum(["planned", "done", "cancelled"]).optional(),
      opportunity_id: zId.optional(), customer_id: zId.optional(), lead_id: zId.optional(), q: z.string().max(100).optional()
    }).parse(req.query ?? {});
    const tz = f.tz ?? ctx.member.timezone ?? ctx.tenant.timezone;
    if (!isValidTz(tz)) throw new DomainError("VALIDATION_FAILED", "Múi giờ IANA không hợp lệ", { fieldErrors: { tz: "Không hợp lệ" } });
    const today = localParts(ctx.now(), tz).date;
    const view = f.view ?? "week";
    const base = f.date ?? today;
    let from = base;
    let toExcl = addDays(base, 1);
    if (view === "week") {
      from = mondayOf(base);
      toExcl = addDays(from, 7);
    } else if (view === "range") {
      from = f.from ?? base;
      toExcl = addDays(f.to ?? addDays(from, 6), 1);
      if (Date.parse(toExcl) - Date.parse(from) > 62 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Khoảng thời gian tối đa 62 ngày", { fieldErrors: { to: "Quá dài" } });
    }
    const fromUtc = new Date(localToUtc(from, "00:00", tz)).toISOString();
    const toUtc = new Date(localToUtc(toExcl, "00:00", tz)).toISOString();
    const participant = f.participant === "me" ? ctx.member.id : f.participant;
    const kinds = f.kind ? f.kind.split(",").filter((k) => (ACTIVITY_KINDS as readonly string[]).includes(k)) : null;

    const filters = (params: unknown[]): string => {
      const w: string[] = [];
      const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
      if (participant) { const x = p(participant); w.push(`(a.owner_id = ${x} OR ${x} = ANY(a.participant_ids))`); }
      if (kinds?.length) w.push(`a.kind = ANY(${p(kinds)})`);
      if (f.opportunity_id) w.push(`a.opportunity_id = ${p(f.opportunity_id)}`);
      if (f.customer_id) w.push(`a.customer_id = ${p(f.customer_id)}`);
      if (f.lead_id) w.push(`a.lead_id = ${p(f.lead_id)}`);
      return w.length ? ` AND ${w.join(" AND ")}` : "";
    };
    const when = "COALESCE(a.start_at, a.due_at, a.done_at, a.created_at)";
    const params: unknown[] = [fromUtc, toUtc];
    let sql = `SELECT a.* FROM activities a WHERE ${when} >= $1 AND ${when} < $2${filters(params)}`;
    if (f.status) { params.push(f.status); sql += ` AND a.status = $${params.length}`; }
    sql += ` AND ${activityVisibilitySql(ctx, "a", params)} ORDER BY ${when}, a.id LIMIT 500`;
    let rows = await ctx.q(sql, params);
    if (f.q?.trim()) rows = rows.filter((r: any) => fold(`${r.subject} ${r.body ?? ""}`).includes(fold(f.q!)));

    const op: unknown[] = [ctx.nowIso()];
    let osql = `SELECT a.* FROM activities a WHERE a.status = 'planned' AND COALESCE(a.due_at, a.start_at) < $1${filters(op)}`;
    if (!participant) { op.push(ctx.member.id); osql += ` AND a.owner_id = $${op.length}`; }
    osql += ` AND ${activityVisibilitySql(ctx, "a", op)} ORDER BY COALESCE(a.due_at, a.start_at) LIMIT 50`;
    const overdueRows = await ctx.q(osql, op);

    const ed = await editableFn(ctx);
    const items = await serializeMany(ctx, rows, tz, ed);
    const overdue = await serializeMany(ctx, overdueRows, tz, ed);
    const ws = await workspaceState(ctx);
    const byKind: Record<string, number> = {};
    for (const i of items) byKind[i.kind] = (byKind[i.kind] ?? 0) + 1;
    const days: string[] = [];
    for (let dte = from; dte < toExcl; dte = addDays(dte, 1)) days.push(dte);
    return sendOk(reply, {
      range: { view, from, to: addDays(toExcl, -1), days, tz, from_utc: fromUtc, to_utc: toUtc },
      today, now: ctx.nowIso(), items, overdue,
      counts: { total: items.length, planned: items.filter((i) => i.status === "planned").length, done: items.filter((i) => i.status === "done").length, cancelled: items.filter((i) => i.status === "cancelled").length, by_kind: byKind, overdue: overdue.length },
      workspace: ws, outcomes: OUTCOMES, kinds: KIND_LABEL
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings: ws.status !== "connected" ? ["Workspace chưa kết nối: lịch chỉ lưu trong CRM, không gửi lời mời hay đồng bộ ra ngoài."] : [] }));
  });

  app.get("/api/v1/activities/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { tz } = z.object({ tz: z.string().max(64).optional() }).parse(req.query ?? {});
    return sendOk(reply, await activityDetail(ctx, id, tz), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Kiểm tra trùng lịch trước khi xác nhận (không ghi). */
  app.get("/api/v1/activities/availability", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("activity.use");
    const f = z.object({ start_at: zIso, end_at: zIso, people: z.string().max(2000), exclude: zId.optional(), tz: z.string().max(64).optional() }).parse(req.query ?? {});
    const tz = f.tz && isValidTz(f.tz) ? f.tz : ctx.member.timezone;
    const people = [...new Set(f.people.split(",").map((s) => s.trim()).filter(Boolean))].slice(0, 20);
    const conflicts = await findConflicts(ctx, people, new Date(f.start_at).toISOString(), new Date(f.end_at).toISOString(), f.exclude ?? null, tz);
    return sendOk(reply, { conflicts }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/activities", async (req, reply) =>
    withIdempotency(req, reply, "POST /activities", async () => {
      const ctx = req.ctx;
      ctx.require("activity.use");
      const b = zNewActivity.parse(req.body ?? {});
      const p = await prepareActivity(ctx, b);
      await ctx.tx(async (q) => {
        await insertActivity(q, ctx, p);
        await ctx.audit(q, { action: "activity.create", object_type: "activity", object_id: p.id, summary: `Tạo ${KIND_LABEL[p.kind].toLowerCase()}: ${p.subject}`, after: { start_at: p.start_at, end_at: p.end_at, due_at: p.due_at, timezone: p.timezone, event_id: p.event_id, conflicts_confirmed: p.conflicts.length } });
        await ctx.outbox(q, { aggregate_type: "activity", aggregate_id: p.id, aggregate_version: 1, type: "ActivityScheduled", payload: { activity_id: p.id, kind: p.kind, event_id: p.event_id, opportunity_id: p.opportunity_id, lead_id: p.lead_id } });
        const invitees = p.participant_ids.filter((m) => m !== ctx.member.id);
        if (invitees.length) await notify(q, { tenant_id: ctx.tenant.id, member_ids: invitees, kind: "activity_invite", title: `Mời tham gia: ${p.subject}`, body: p.start_at ? "Lịch trong CRM (chưa đồng bộ Workspace)" : null, link: `/activities?id=${p.id}`, object_type: "activity", object_id: p.id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
        if (p.owner_id !== ctx.member.id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [p.owner_id], kind: "activity_assigned", title: `Được giao: ${p.subject}`, link: `/activities?id=${p.id}`, object_type: "activity", object_id: p.id, actor_member_id: ctx.member.id, dedupe_key: `activity_assigned:${p.id}`, at: ctx.nowIso() });
      });
      const to = await audiences(ctx, p);
      ctx.emit({ to, type: "activity.updated", data: { id: p.id } });
      ctx.emit({ to, type: "badge.changed", data: {} });
      const data = await activityDetail(ctx, p.id, p.timezone);
      return { status: 201, body: { data: { ...data, confirmed_conflicts: p.conflicts }, meta: ctx.meta({ warnings: p.workspace_sync_state === "not_connected" ? [WS_LABEL.not_connected] : [] }) } };
    }, { required: true })
  );

  app.patch("/api/v1/activities/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /activities/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = zPatch.parse(req.body ?? {});
      const { row } = await requireActivity(ctx, id, "edit");
      assertVersion(row.version, b.expected_version, "Hoạt động");
      const fe: Record<string, string> = {};
      if (b.is_private !== undefined && b.is_private !== row.is_private && row.owner_id !== ctx.member.id && row.created_by !== ctx.member.id) fe.is_private = "Chỉ người phụ trách hoặc người tạo đổi chế độ riêng tư";
      if (b.participant_ids && row.status !== "planned") fe.participant_ids = "Chỉ đổi người tham gia khi hoạt động còn đang lên lịch";
      if ((b.outcome_note !== undefined) && row.status !== "done") fe.outcome_note = "Ghi chú kết quả chỉ có khi đã hoàn thành";
      if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Không cập nhật được", { fieldErrors: fe });
      validateNextStep(b.next_step ?? row.next_step, b.next_step_due_at ?? iso(row.next_step_due_at));
      if (b.participant_ids) {
        const ms = await ctx.q<{ id: string; status: string }>("SELECT id, status FROM members WHERE id = ANY($1)", [b.participant_ids]);
        if (ms.length !== new Set(b.participant_ids).size || ms.some((m) => m.status === "left" || m.status === "locked")) throw new DomainError("VALIDATION_FAILED", "Người tham gia không hợp lệ", { fieldErrors: { participant_ids: "Có người không hợp lệ, đã nghỉ việc hoặc bị khoá" } });
      }
      const set: string[] = [];
      const params: unknown[] = [id, b.expected_version];
      const put = (col: string, v: unknown) => { params.push(v); set.push(`${col} = $${params.length}`); };
      if (b.subject !== undefined) put("subject", b.subject);
      if (b.body !== undefined) put("body", b.body);
      if (b.location !== undefined) put("location", b.location);
      if (b.reminder_minutes !== undefined) put("reminder_minutes", b.reminder_minutes);
      if (b.is_private !== undefined) put("is_private", b.is_private);
      if (b.participant_ids !== undefined) put("participant_ids", [...new Set(b.participant_ids)].filter((p) => p !== row.owner_id));
      if (b.outcome_note !== undefined) put("outcome_note", b.outcome_note);
      if (b.next_step !== undefined) put("next_step", b.next_step);
      if (b.next_step_due_at !== undefined) put("next_step_due_at", b.next_step_due_at);
      put("updated_at", ctx.nowIso());
      const updated = await ctx.tx(async (q) => {
        const r = await q.query(`UPDATE activities SET ${set.join(", ")}, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version`, params);
        if (!r.rows.length) return null;
        await ctx.audit(q, { action: "activity.update", object_type: "activity", object_id: id, summary: `Cập nhật hoạt động: ${b.subject ?? row.subject}`, before: { version: row.version }, after: { version: r.rows[0].version, fields: Object.keys(b).filter((k) => k !== "expected_version") } });
        return r.rows[0];
      });
      if (!updated) {
        const cur = (await ctx.q<{ version: number }>("SELECT version FROM activities WHERE id = $1", [id]))[0];
        assertVersion(cur?.version ?? -1, b.expected_version, "Hoạt động");
      }
      ctx.emit({ to: await audiences(ctx, row), type: "activity.updated", data: { id } });
      return { status: 200, body: { data: await activityDetail(ctx, id), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Đổi lịch: cập nhật CÙNG bản ghi + event_id, giữ lịch sử (audit before/after), kiểm trùng lịch. */
  app.post("/api/v1/activities/:id/reschedule", async (req, reply) =>
    withIdempotency(req, reply, "POST /activities/:id/reschedule", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = zReschedule.parse(req.body ?? {});
      const { row } = await requireActivity(ctx, id, "edit");
      assertVersion(row.version, b.expected_version, "Hoạt động");
      assertTransition("activity", row.status, "planned");
      const tz = b.timezone ?? row.timezone;
      if (!isValidTz(tz)) throw new DomainError("VALIDATION_FAILED", "Múi giờ IANA không hợp lệ", { fieldErrors: { timezone: "Không hợp lệ" } });
      const oldStart = iso(row.start_at);
      const oldEnd = iso(row.end_at);
      let start = b.start_at !== undefined ? (b.start_at ? new Date(b.start_at).toISOString() : null) : oldStart;
      let end = b.end_at !== undefined ? (b.end_at ? new Date(b.end_at).toISOString() : null) : oldEnd;
      const due = b.due_at !== undefined ? (b.due_at ? new Date(b.due_at).toISOString() : null) : iso(row.due_at);
      // Chỉ đổi bắt đầu: giữ nguyên thời lượng
      if (b.start_at && b.end_at === undefined && oldStart && oldEnd) end = new Date(Date.parse(start!) + (Date.parse(oldEnd) - Date.parse(oldStart))).toISOString();
      if (row.kind === "meeting" && (!start || !end)) throw new DomainError("VALIDATION_FAILED", "Cuộc hẹn cần bắt đầu và kết thúc", { fieldErrors: { start_at: "Bắt buộc", end_at: "Bắt buộc" } });
      if (start && end && Date.parse(end) <= Date.parse(start)) throw new DomainError("VALIDATION_FAILED", "Kết thúc phải sau bắt đầu", { fieldErrors: { end_at: "Không hợp lệ" } });
      if (!start && !due) throw new DomainError("VALIDATION_FAILED", "Cần thời điểm mới", { fieldErrors: { start_at: "Bắt buộc" } });
      if (start && !end) end = new Date(Date.parse(start) + 15 * 60_000).toISOString();
      const people = [row.owner_id, ...((row.participant_ids ?? []) as string[])];
      const conflicts = start && end ? await findConflicts(ctx, people, start, end, id, tz) : [];
      if (conflicts.length && !b.confirm_conflict) throw new DomainError("CONFLICT", "Khung giờ mới trùng lịch người tham gia. Xem lại trước khi xác nhận.", { context: { conflicts } });
      const ws = await workspaceState(ctx);
      const eventId = row.event_id ?? (start ? `evt_${String(id).replace(/^act_/, "")}` : null);
      const wsState = start ? (ws.calendar ? "pending" : "not_connected") : row.workspace_sync_state;
      const ok = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE activities SET start_at = $3, end_at = $4, due_at = $5, timezone = $6, event_id = $7, workspace_sync_state = $8, updated_at = $9, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'planned' RETURNING version", [id, b.expected_version, start, end, due, tz, eventId, wsState, ctx.nowIso()]);
        if (!r.rows.length) return false;
        await ctx.audit(q, { action: "activity.reschedule", object_type: "activity", object_id: id, summary: `Đổi lịch: ${row.subject}`, reason: b.reason ?? null, before: { start_at: oldStart, end_at: oldEnd, due_at: iso(row.due_at), timezone: row.timezone, event_id: row.event_id }, after: { start_at: start, end_at: end, due_at: due, timezone: tz, event_id: eventId } });
        await ctx.outbox(q, { aggregate_type: "activity", aggregate_id: id, aggregate_version: r.rows[0].version, type: "ActivityRescheduled", payload: { activity_id: id, event_id: eventId } });
        const others = ((row.participant_ids ?? []) as string[]).concat(row.owner_id).filter((m) => m !== ctx.member.id);
        if (others.length) await notify(q, { tenant_id: ctx.tenant.id, member_ids: others, kind: "activity_rescheduled", title: `Đổi lịch: ${row.subject}`, link: `/activities?id=${id}`, object_type: "activity", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `activity_rescheduled:${id}:${r.rows[0].version}`, at: ctx.nowIso() });
        return true;
      });
      if (!ok) {
        const cur = (await ctx.q<{ version: number; status: string }>("SELECT version, status FROM activities WHERE id = $1", [id]))[0];
        assertVersion(cur?.version ?? -1, b.expected_version, "Hoạt động");
        throw new DomainError("CONFLICT", "Hoạt động không còn ở trạng thái lên lịch");
      }
      const to = await audiences(ctx, row);
      ctx.emit({ to, type: "activity.updated", data: { id } });
      return { status: 200, body: { data: { ...(await activityDetail(ctx, id, tz)), confirmed_conflicts: conflicts }, meta: ctx.meta({ warnings: wsState === "not_connected" ? [WS_LABEL.not_connected] : [] }) } };
    }, { required: true })
  );

  app.post("/api/v1/activities/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /activities/:id/cancel", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = zCancel.parse(req.body ?? {});
      const { row } = await requireActivity(ctx, id, "edit");
      assertVersion(row.version, b.expected_version, "Hoạt động");
      assertTransition("activity", row.status, "cancelled");
      const ok = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE activities SET status = 'cancelled', cancel_reason = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'planned' RETURNING version", [id, b.expected_version, b.reason, ctx.nowIso()]);
        if (!r.rows.length) return false;
        await ctx.audit(q, { action: "activity.cancel", object_type: "activity", object_id: id, summary: `Huỷ: ${row.subject}`, reason: b.reason, before: { status: row.status, event_id: row.event_id }, after: { status: "cancelled", event_id: row.event_id } });
        await ctx.outbox(q, { aggregate_type: "activity", aggregate_id: id, aggregate_version: r.rows[0].version, type: "ActivityCancelled", payload: { activity_id: id, event_id: row.event_id } });
        const others = ((row.participant_ids ?? []) as string[]).concat(row.owner_id).filter((m) => m !== ctx.member.id);
        if (others.length) await notify(q, { tenant_id: ctx.tenant.id, member_ids: others, kind: "activity_cancelled", title: `Huỷ lịch: ${row.subject}`, body: b.reason, link: `/activities?id=${id}`, object_type: "activity", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `activity_cancelled:${id}`, at: ctx.nowIso() });
        return true;
      });
      if (!ok) {
        const cur = (await ctx.q<{ version: number }>("SELECT version FROM activities WHERE id = $1", [id]))[0];
        assertVersion(cur?.version ?? -1, b.expected_version, "Hoạt động");
        throw new DomainError("CONFLICT", "Hoạt động không còn ở trạng thái lên lịch");
      }
      const to = await audiences(ctx, row);
      ctx.emit({ to, type: "activity.updated", data: { id } });
      ctx.emit({ to, type: "badge.changed", data: {} });
      return { status: 200, body: { data: await activityDetail(ctx, id), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Hoàn thành với kết quả phù hợp loại (AC25: kiểm expected_version trước khi ghi; nháp trên thiết bị không phải đã lưu). */
  app.post("/api/v1/activities/:id/complete", async (req, reply) =>
    withIdempotency(req, reply, "POST /activities/:id/complete", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = zComplete.parse(req.body ?? {});
      const { row } = await requireActivity(ctx, id, "edit");
      assertVersion(row.version, b.expected_version, "Hoạt động");
      assertTransition("activity", row.status, "done");
      const kind = row.kind as ActivityKind;
      validateOutcome(kind, b.outcome);
      validateNextStep(b.next_step, b.next_step_due_at);
      const now = ctx.nowIso();
      let start = iso(row.start_at);
      let end = iso(row.end_at);
      if (kind === "call" && b.duration_minutes !== undefined && b.duration_minutes !== null) {
        if (!start || Date.parse(start) > Date.parse(now)) start = new Date(Date.parse(now) - b.duration_minutes * 60_000).toISOString();
        end = new Date(Date.parse(start) + b.duration_minutes * 60_000).toISOString();
      }
      const res = await ctx.tx(async (q) => {
        const r = await q.query(
          "UPDATE activities SET status = 'done', done_at = $3, outcome = $4, outcome_note = COALESCE($5, outcome_note), next_step = $6, next_step_due_at = $7, start_at = $8, end_at = $9, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'planned' RETURNING version",
          [id, b.expected_version, now, b.outcome, b.outcome_note ?? null, b.next_step ?? null, b.next_step_due_at ?? null, start, end]
        );
        if (!r.rows.length) return null;
        await applyCompletionEffects(q, { kind, outcome: b.outcome, lead_id: row.lead_id, opportunity_id: row.opportunity_id, at: now });
        const followUp = b.create_follow_up && b.next_step && b.next_step_due_at ? await insertFollowUp(q, ctx, row as any, b.next_step, b.next_step_due_at) : null;
        await ctx.audit(q, { action: "activity.complete", object_type: "activity", object_id: id, summary: `Hoàn thành ${KIND_LABEL[kind].toLowerCase()}: ${OUTCOMES[kind][b.outcome]}`, before: { status: row.status, version: row.version }, after: { status: "done", outcome: b.outcome, connected: isConnected(kind, b.outcome), follow_up_id: followUp } });
        await ctx.outbox(q, { aggregate_type: "activity", aggregate_id: id, aggregate_version: r.rows[0].version, type: "ActivityCompleted", payload: { activity_id: id, kind, outcome: b.outcome, connected: isConnected(kind, b.outcome), lead_id: row.lead_id, opportunity_id: row.opportunity_id } });
        return { followUp };
      });
      if (!res) {
        const cur = (await ctx.q<{ version: number; status: string }>("SELECT version, status FROM activities WHERE id = $1", [id]))[0];
        assertVersion(cur?.version ?? -1, b.expected_version, "Hoạt động");
        throw new DomainError("CONFLICT", "Hoạt động đã được hoàn thành hoặc huỷ trước đó");
      }
      const to = await audiences(ctx, row);
      ctx.emit({ to, type: "activity.updated", data: { id } });
      ctx.emit({ to, type: "badge.changed", data: {} });
      if (row.lead_id) ctx.emit({ to: [row.owner_id, ctx.member.id], type: "lead.updated", data: { id: row.lead_id } });
      if (row.opportunity_id) ctx.emit({ to: [row.owner_id, ctx.member.id], type: "opportunity.updated", data: { id: row.opportunity_id } });
      const data = await activityDetail(ctx, id);
      return { status: 200, body: { data: { ...data, follow_up_id: res.followUp }, meta: ctx.meta() } };
    }, { required: true })
  );
}
