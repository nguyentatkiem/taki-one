/**
 * M22 Tạo cuộc họp, chi tiết, sửa, phản hồi, huỷ (AC09). Hợp đồng POST /api/v1/meetings ở docs/DEV_GUIDE.md.
 * - Cảnh báo trùng giờ (không lộ tên lịch của người khác); người tạo quyết định tiếp tục bằng force=true.
 * - Có source_conversation_id: phát thẻ cuộc họp vào hội thoại (người tạo phải gửi được tin và tạo thẻ ở đó).
 * - Người được mời nhận thông báo (category calendar) với giờ theo múi giờ của chính họ.
 * - Huỷ: thu hồi liên kết tham gia (join_token), cập nhật lịch và thẻ, thông báo người tham dự.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, newId } from "@taki/domain";
import { randomBytes } from "node:crypto";
import type { Queryable } from "@taki/db";
import { sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { conversationAccess, documentAccess, fileReadable, groupCan, requireConversationPost, type FileRow } from "../../lib/access";
import { emitCardUpdated, postCard } from "../../lib/messages";
import { notify } from "../../lib/notify";
import type { Ctx } from "../../context";
import {
  buildCard, emitMeeting, findConflicts, inRoom, isValidTz, joinState, localTime, ms, RECURRENCE_LABEL, requireHost, requireMeeting, RESPONSE_LABEL, STATUS_LABEL, viewerTz, waitingInLobby,
  type AttendeeRow, type MeetingAccess, type MeetingRow
} from "./g4-lib";

const zIso = z.string().max(40).refine((v) => /T/.test(v) && !Number.isNaN(Date.parse(v)), "Thời điểm không hợp lệ (ISO 8601)");
const zIds = (max: number) => z.array(z.string().trim().min(1).max(80)).max(max);

export const zCreateMeeting = z.strictObject({
  title: z.string().trim().min(3, "Tiêu đề tối thiểu 3 ký tự").max(200),
  start_at: zIso,
  end_at: zIso,
  timezone: z.string().max(64),
  attendee_member_ids: zIds(200),
  agenda: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
  location: z.string().trim().max(200).nullable().optional(),
  online: z.boolean().optional(),
  recurrence: z.enum(["none", "daily", "weekly", "monthly"]).optional(),
  lobby_enabled: z.boolean().optional(),
  document_ids: zIds(20).optional(),
  file_ids: zIds(20).optional(),
  source_conversation_id: z.string().max(80).nullable().optional(),
  force: z.boolean().optional()
});

const zPatchMeeting = z.strictObject({
  expected_version: z.number().int(),
  title: z.string().trim().min(3).max(200).optional(),
  start_at: zIso.optional(),
  end_at: zIso.optional(),
  timezone: z.string().max(64).optional(),
  attendee_member_ids: zIds(200).optional(),
  agenda: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
  location: z.string().trim().max(200).nullable().optional(),
  online: z.boolean().optional(),
  recurrence: z.enum(["none", "daily", "weekly", "monthly"]).optional(),
  lobby_enabled: z.boolean().optional(),
  document_ids: zIds(20).optional(),
  file_ids: zIds(20).optional(),
  force: z.boolean().optional()
});

function validateTime(ctx: Ctx, startIso: string, endIso: string, tz: string) {
  if (!isValidTz(tz)) throw new DomainError("VALIDATION_FAILED", "Múi giờ không hợp lệ", { fieldErrors: { timezone: "Chọn múi giờ trong danh sách" } });
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  if (e <= s) throw new DomainError("VALIDATION_FAILED", "Giờ kết thúc phải sau giờ bắt đầu", { fieldErrors: { end_at: "Sau giờ bắt đầu" } });
  if (e - s > 12 * 3_600_000) throw new DomainError("VALIDATION_FAILED", "Cuộc họp dài tối đa 12 giờ", { fieldErrors: { end_at: "Tối đa 12 giờ" } });
  if (e <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Thời gian cuộc họp đã qua", { fieldErrors: { start_at: "Chọn thời gian sắp tới" } });
  return { s, e };
}

/** Người tham dự hợp lệ: thành viên đang hoạt động; khách chỉ mời được khi khách thuộc hội thoại nguồn. */
async function checkAttendees(ctx: Ctx, ids: string[], sourceConversationId: string | null): Promise<{ id: string; timezone: string; kind: string }[]> {
  if (!ids.length) return [];
  const rows = await ctx.q<{ id: string; status: string; kind: string; timezone: string; display_name: string }>("SELECT id, status, kind, timezone, display_name FROM members WHERE id = ANY($1)", [ids]);
  const missing = ids.filter((id) => !rows.some((r) => r.id === id));
  if (missing.length) throw new DomainError("VALIDATION_FAILED", "Có người tham dự không tồn tại trong doanh nghiệp", { fieldErrors: { attendee_member_ids: "Chọn lại người tham dự" } });
  const inactive = rows.filter((r) => r.status !== "active");
  if (inactive.length) throw new DomainError("MEMBER_INACTIVE", `Không mời được người đã nghỉ việc hoặc bị khoá: ${inactive.map((r) => r.display_name).join(", ")}`, { context: { member_ids: inactive.map((r) => r.id) } });
  const guests = rows.filter((r) => r.kind === "guest");
  if (guests.length) {
    const ok = sourceConversationId ? (await ctx.q<{ member_id: string }>("SELECT member_id FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL AND member_id = ANY($2)", [sourceConversationId, guests.map((g) => g.id)])).map((r) => r.member_id) : [];
    const bad = guests.filter((g) => !ok.includes(g.id));
    if (bad.length) throw new DomainError("VALIDATION_FAILED", "Khách bên ngoài chỉ được mời từ hội thoại có khách đó", { fieldErrors: { attendee_member_ids: bad.map((b) => b.display_name).join(", ") } });
  }
  return rows.map((r) => ({ id: r.id, timezone: r.timezone, kind: r.kind }));
}

async function checkAttachments(ctx: Ctx, fileIds: string[], documentIds: string[]) {
  for (const fid of fileIds) {
    const f = (await ctx.q<FileRow & { status: string }>("SELECT * FROM files WHERE id = $1", [fid]))[0];
    if (!f || !(await fileReadable(ctx, f))) throw new DomainError("NOT_FOUND", "Không tìm thấy tệp đính kèm");
    if (f.status === "blocked") throw new DomainError("FILE_BLOCKED");
    if (f.status === "revoked" || f.status === "failed") throw new DomainError("VALIDATION_FAILED", "Tệp đã bị thu hồi hoặc tải lên thất bại");
  }
  for (const did of documentIds) {
    const a = await documentAccess(ctx, did);
    if (!a?.access.read) throw new DomainError("NOT_FOUND", "Không tìm thấy tài liệu");
  }
}

/** Thông báo cho người được mời, nhóm theo múi giờ để mỗi người thấy giờ của mình. */
export async function notifyByTz(ctx: Ctx, q: Queryable, m: Pick<MeetingRow, "id" | "title" | "start_at" | "end_at">, recipients: { id: string; timezone: string }[], n: { kind: string; title: string; body: (timeText: string) => string; link: string; dedupe: string; priority?: "normal" | "high" | "urgent" }) {
  const byTz = new Map<string, string[]>();
  for (const r of recipients) {
    if (r.id === ctx.member.id) continue;
    const tz = isValidTz(r.timezone) ? r.timezone : ctx.tenant.timezone;
    if (!byTz.has(tz)) byTz.set(tz, []);
    byTz.get(tz)!.push(r.id);
  }
  for (const [tz, ids] of byTz) {
    await notify(q, { tenant_id: ctx.tenant.id, member_ids: ids, category: "calendar", kind: n.kind, title: n.title, body: n.body(localTime(m.start_at, m.end_at, tz).text), link: n.link, object_type: "meeting", object_id: m.id, actor_member_id: ctx.member.id, priority: n.priority ?? "normal", dedupe_key: n.dedupe, at: ctx.nowIso() });
  }
}

async function ensureFileRefs(ctx: Ctx, q: Queryable, meetingId: string, fileIds: string[]) {
  for (const fid of fileIds) {
    const ex = (await q.query("SELECT 1 FROM file_refs WHERE file_id = $1 AND target_type = 'meeting' AND target_id = $2 AND revoked_at IS NULL", [fid, meetingId])).rows;
    if (!ex.length) await q.query("INSERT INTO file_refs (id, tenant_id, file_id, target_type, target_id, shared_by, mode, created_at) VALUES ($1,$2,$3,'meeting',$4,$5,'reference',$6)", [newId("fref"), ctx.tenant.id, fid, meetingId, ctx.member.id, ctx.nowIso()]);
  }
}

/** Chi tiết cuộc họp theo người xem (giờ theo múi giờ người xem, quyền thao tác). */
export async function meetingDetail(ctx: Ctx, a: MeetingAccess) {
  const { m, attendees, me, isHost } = a;
  const tz = viewerTz(ctx);
  const now = ctx.now().getTime();
  const people = await membersLite(ctx, [m.organizer_member_id, ...attendees.map((x) => x.member_id)]);
  const docs: { id: string; title: string }[] = [];
  for (const did of m.document_ids ?? []) {
    const d = await documentAccess(ctx, did);
    if (d?.access.read) docs.push({ id: did, title: d.doc.title });
  }
  let source: { id: string; name: string | null; kind: string } | null = null;
  if (m.source_conversation_id) {
    const ca = await conversationAccess(ctx, m.source_conversation_id);
    if (ca?.canRead) source = { id: ca.conv.id, name: ca.conv.name, kind: ca.conv.kind };
  }
  const minutes = (await ctx.q<{ status: string; version: number }>("SELECT status, version FROM meeting_minutes WHERE meeting_id = $1", [m.id]))[0] ?? null;
  const rec = (await ctx.q<{ id: string; has_transcript: boolean; duration_seconds: number | null }>("SELECT id, has_transcript, duration_seconds FROM meeting_recordings WHERE meeting_id = $1 ORDER BY started_at DESC LIMIT 1", [m.id]))[0] ?? null;
  const js = joinState(m, now);
  const counts = { total: attendees.length, accepted: 0, tentative: 0, declined: 0, pending: 0 } as Record<string, number>;
  for (const x of attendees) counts[x.response] = (counts[x.response] ?? 0) + 1;
  const sorted = [...attendees].sort((x, y) => (x.member_id === m.organizer_member_id ? -1 : y.member_id === m.organizer_member_id ? 1 : (people.get(x.member_id)?.display_name ?? "").localeCompare(people.get(y.member_id)?.display_name ?? "", "vi")));
  return {
    id: m.id,
    title: m.title,
    status: m.status,
    status_label: m.status === "scheduled" && now >= ms(m.start_at) && now < ms(m.end_at) ? "Đến giờ họp" : STATUS_LABEL[m.status],
    version: Number(m.version),
    start_at: new Date(ms(m.start_at)).toISOString(),
    end_at: new Date(ms(m.end_at)).toISOString(),
    timezone: m.timezone,
    local: localTime(m.start_at, m.end_at, tz),
    meeting_local: m.timezone !== tz ? localTime(m.start_at, m.end_at, m.timezone) : null,
    duration_minutes: Math.round((ms(m.end_at) - ms(m.start_at)) / 60_000),
    agenda: m.agenda ?? [],
    location: m.location,
    online: m.online,
    recurrence: m.recurrence,
    recurrence_label: RECURRENCE_LABEL[m.recurrence],
    lobby_enabled: m.lobby_enabled,
    organizer: lite(people, m.organizer_member_id),
    is_host: isHost,
    my_response: me?.response ?? null,
    my_response_label: me ? RESPONSE_LABEL[me.response] : null,
    attendees: sorted.map((x) => ({ member: lite(people, x.member_id), member_id: x.member_id, response: x.response, response_label: RESPONSE_LABEL[x.response], required: x.required, is_host: x.member_id === m.organizer_member_id, can_present: x.can_present || x.member_id === m.organizer_member_id, in_room: inRoom(x), waiting: waitingInLobby(m, x) })),
    counts,
    file_ids: m.file_ids ?? [],
    documents: docs,
    source_conversation: source,
    room_conversation_id: m.room_conversation_id,
    recording: { enabled: m.recording_enabled, started_at: m.recording_started_at ? new Date(ms(m.recording_started_at)).toISOString() : null, has_record: Boolean(rec), has_transcript: Boolean(rec?.has_transcript) },
    join: { open: js.open, reason: js.reason, url: js.open ? `/meetings/${m.id}/lobby` : null },
    cancelled_reason: m.cancelled_reason,
    started_at: m.started_at ? new Date(ms(m.started_at)).toISOString() : null,
    ended_at: m.ended_at ? new Date(ms(m.ended_at)).toISOString() : null,
    minutes: minutes ? { status: minutes.status, status_label: minutes.status === "draft" ? "Bản nháp" : minutes.status === "approved" ? "Đã duyệt" : "Đã phát hành", version: Number(minutes.version) } : null,
    can: {
      edit: isHost && m.status === "scheduled",
      cancel: isHost && m.status === "scheduled",
      end: isHost && (m.status === "live" || m.status === "scheduled"),
      respond: Boolean(me) && !isHost && m.status === "scheduled",
      record: (isHost || ctx.has("meeting.record")) && m.status === "live",
      minutes: m.status === "ended" || Boolean(minutes)
    },
    server_now: new Date(now).toISOString()
  };
}

export async function register(app: FastifyInstance) {
  app.post("/api/v1/meetings", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings", async () => {
      const ctx = req.ctx;
      ctx.require("meeting.create");
      const body = zCreateMeeting.parse(req.body ?? {});
      const { s, e } = validateTime(ctx, body.start_at, body.end_at, body.timezone);
      const source = body.source_conversation_id ?? null;
      if (source) {
        const ca = await requireConversationPost(ctx, source);
        if (!groupCan(ca, "create_card")) throw new DomainError("SCOPE_DENIED", "Bạn không được tạo thẻ trong hội thoại này");
      }
      const invitees = [...new Set(body.attendee_member_ids)].filter((id) => id !== ctx.member.id);
      if (!invitees.length) throw new DomainError("VALIDATION_FAILED", "Chọn ít nhất một người tham dự", { fieldErrors: { attendee_member_ids: "Chọn ít nhất một người" } });
      const people = await checkAttendees(ctx, invitees, source);
      const fileIds = [...new Set(body.file_ids ?? [])];
      const documentIds = [...new Set(body.document_ids ?? [])];
      await checkAttachments(ctx, fileIds, documentIds);
      const conflicts = await findConflicts(ctx, [ctx.member.id, ...invitees], s, e, null);
      if (conflicts.length && !body.force) {
        throw new DomainError("CONFLICT", `Trùng giờ với lịch của ${conflicts.length} người. Đổi giờ hoặc chọn tiếp tục.`, { context: { reason: "schedule_conflict", can_force: true, conflicts } });
      }
      const id = newId("mtg");
      const now = ctx.nowIso();
      const token = randomBytes(18).toString("base64url");
      const startIso = new Date(s).toISOString();
      const endIso = new Date(e).toISOString();
      const m = { id, title: body.title, start_at: startIso, end_at: endIso };
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO meetings (id, tenant_id, title, organizer_member_id, start_at, end_at, timezone, agenda, location, online, recurrence, lobby_enabled, source_conversation_id, status, join_token, recording_enabled, document_ids, file_ids, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'scheduled',$14,false,$15,$16,$4,$17,$17,1)`,
          [id, ctx.tenant.id, body.title, ctx.member.id, startIso, endIso, body.timezone, JSON.stringify(body.agenda ?? []), body.location ?? null, body.online ?? true, body.recurrence ?? "none", body.lobby_enabled ?? true, source, token, documentIds, fileIds, now]
        );
        await q.query("INSERT INTO meeting_attendees (tenant_id, meeting_id, member_id, response, required, responded_at, can_present) VALUES ($1,$2,$3,'accepted',true,$4,true)", [ctx.tenant.id, id, ctx.member.id, now]);
        for (const mid of invitees) await q.query("INSERT INTO meeting_attendees (tenant_id, meeting_id, member_id, response, required) VALUES ($1,$2,$3,'pending',true)", [ctx.tenant.id, id, mid]);
        await ensureFileRefs(ctx, q, id, fileIds);
        if (source) await postCard(ctx, q, source, { type: "meeting", object_id: id, version: 1, body: `Mời họp: ${body.title}` });
        await notifyByTz(ctx, q, m, people, { kind: "meeting.invited", title: `Lời mời họp: ${body.title}`, body: (t) => `${t} · Chủ trì: ${ctx.member.display_name}`, link: `/meetings/${id}`, dedupe: `meeting.invited:${id}` });
        await ctx.audit(q, { action: "meeting.create", object_type: "meeting", object_id: id, summary: `Tạo cuộc họp "${body.title}" với ${invitees.length} người được mời${conflicts.length ? ` (tiếp tục dù trùng giờ với ${conflicts.length} người)` : ""}`, after: { start_at: startIso, end_at: endIso, timezone: body.timezone, attendees: invitees.length, source_conversation_id: source } });
        await ctx.outbox(q, { aggregate_type: "meeting", aggregate_id: id, aggregate_version: 1, type: "meeting.created", payload: { meeting_id: id, version: 1, attendee_count: invitees.length + 1, source_conversation_id: source } });
      });
      emitMeeting(ctx, { id }, [ctx.member.id, ...invitees], { kind: "created" });
      const detail = await meetingDetail(ctx, await requireMeeting(ctx, id));
      const warnings = conflicts.length ? [`Đã tạo dù trùng giờ với lịch của ${conflicts.length} người`] : [];
      return { status: 201, body: { data: { ...detail, conflicts }, meta: ctx.meta({ warnings }) } };
    }, { required: true })
  );

  /** Cuộc họp của tôi: sắp tới (mặc định), đã qua hoặc tất cả. */
  app.get("/api/v1/meetings", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("calendar.use");
    const qv = z.object({ range: z.enum(["upcoming", "past", "all"]).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query ?? {});
    const range = qv.range ?? "upcoming";
    const now = ctx.now();
    const nowIso = now.toISOString();
    let where = "";
    if (range === "upcoming") where = "AND ((m.status IN ('scheduled','live') AND (m.end_at > $2 OR m.status = 'live')) OR (m.status = 'cancelled' AND m.start_at > $2))";
    else if (range === "past") where = "AND (m.status = 'ended' OR (m.status = 'scheduled' AND m.end_at <= $2))";
    const rows = await ctx.q<MeetingRow & { response: string; attendee_count: number; minutes_status: string | null }>(
      `SELECT m.*, a.response, (SELECT count(*)::int FROM meeting_attendees x WHERE x.meeting_id = m.id) AS attendee_count, (SELECT status FROM meeting_minutes mm WHERE mm.meeting_id = m.id) AS minutes_status
       FROM meetings m JOIN meeting_attendees a ON a.meeting_id = m.id AND a.member_id = $1 WHERE true ${where}
       ORDER BY m.start_at ${range === "past" ? "DESC" : "ASC"} LIMIT ${qv.limit ?? 50}`,
      range === "all" ? [ctx.member.id] : [ctx.member.id, nowIso]
    );
    const tz = viewerTz(ctx);
    const people = await membersLite(ctx, rows.map((r) => r.organizer_member_id));
    const items = rows.map((m) => {
      const js = joinState(m, now.getTime());
      return {
        id: m.id, title: m.title, status: m.status, status_label: m.status === "scheduled" && now.getTime() >= ms(m.start_at) && now.getTime() < ms(m.end_at) ? "Đến giờ họp" : STATUS_LABEL[m.status],
        start_at: new Date(ms(m.start_at)).toISOString(), end_at: new Date(ms(m.end_at)).toISOString(), local: localTime(m.start_at, m.end_at, tz), duration_minutes: Math.round((ms(m.end_at) - ms(m.start_at)) / 60_000),
        my_response: m.response, my_response_label: RESPONSE_LABEL[m.response], is_host: m.organizer_member_id === ctx.member.id, organizer: lite(people, m.organizer_member_id),
        attendee_count: m.attendee_count, location: m.location, online: m.online, lobby_enabled: m.lobby_enabled, recording_enabled: m.recording_enabled,
        join: { open: js.open, reason: js.reason }, minutes_status: m.minutes_status, cancelled_reason: m.cancelled_reason
      };
    });
    return sendOk(reply, { range, tz, items }, ctx.meta({ as_of: nowIso, freshness: "fresh" }));
  });

  app.get("/api/v1/meetings/:id", async (req, reply) => {
    const ctx = req.ctx;
    const a = await requireMeeting(ctx, (req.params as { id: string }).id);
    return sendOk(reply, await meetingDetail(ctx, a), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Thẻ cuộc họp theo người xem (cùng dữ liệu resolver dùng trong chat). */
  app.get("/api/v1/meetings/:id/card", async (req, reply) => {
    const ctx = req.ctx;
    const a = await requireMeeting(ctx, (req.params as { id: string }).id);
    const minutes = (await ctx.q<{ status: string }>("SELECT status FROM meeting_minutes WHERE meeting_id = $1", [a.m.id]))[0]?.status ?? null;
    const org = await membersLite(ctx, [a.m.organizer_member_id]);
    return sendOk(reply, buildCard(a.m, a.attendees, a.me, ctx.member.id, viewerTz(ctx), ctx.now().getTime(), lite(org, a.m.organizer_member_id), minutes), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.patch("/api/v1/meetings/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /meetings/:id", async () => {
      const ctx = req.ctx;
      const body = zPatchMeeting.parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireHost(a, "Chỉ người chủ trì được sửa cuộc họp");
      const { m } = a;
      assertVersion(m.version, body.expected_version, "Cuộc họp");
      if (m.status !== "scheduled") throw new DomainError("CONFLICT", `Không sửa được cuộc họp ${STATUS_LABEL[m.status].toLowerCase()}`);
      const startIso = body.start_at ?? new Date(ms(m.start_at)).toISOString();
      const endIso = body.end_at ?? new Date(ms(m.end_at)).toISOString();
      const tz = body.timezone ?? m.timezone;
      const timeChanged = Date.parse(startIso) !== ms(m.start_at) || Date.parse(endIso) !== ms(m.end_at);
      const { s, e } = timeChanged || body.timezone ? validateTime(ctx, startIso, endIso, tz) : { s: ms(m.start_at), e: ms(m.end_at) };
      const oldIds = a.attendees.map((x) => x.member_id);
      const newSet = body.attendee_member_ids ? [...new Set(body.attendee_member_ids.filter((x) => x !== m.organizer_member_id))] : oldIds.filter((x) => x !== m.organizer_member_id);
      if (!newSet.length) throw new DomainError("VALIDATION_FAILED", "Chọn ít nhất một người tham dự", { fieldErrors: { attendee_member_ids: "Chọn ít nhất một người" } });
      const added = newSet.filter((x) => !oldIds.includes(x));
      const removed = oldIds.filter((x) => x !== m.organizer_member_id && !newSet.includes(x));
      const addedPeople = await checkAttendees(ctx, added, m.source_conversation_id);
      const fileIds = body.file_ids ? [...new Set(body.file_ids)] : m.file_ids ?? [];
      const documentIds = body.document_ids ? [...new Set(body.document_ids)] : m.document_ids ?? [];
      await checkAttachments(ctx, fileIds.filter((f) => !(m.file_ids ?? []).includes(f)), documentIds.filter((d) => !(m.document_ids ?? []).includes(d)));
      const conflicts = timeChanged || added.length ? await findConflicts(ctx, timeChanged ? [m.organizer_member_id, ...newSet] : added, s, e, m.id) : [];
      if (conflicts.length && !body.force) throw new DomainError("CONFLICT", `Trùng giờ với lịch của ${conflicts.length} người. Đổi giờ hoặc chọn tiếp tục.`, { context: { reason: "schedule_conflict", can_force: true, conflicts } });
      const stay = await ctx.q<{ id: string; timezone: string }>("SELECT id, timezone FROM members WHERE id = ANY($1)", [newSet.filter((x) => !added.includes(x))]);
      const removedPeople = await ctx.q<{ id: string; timezone: string }>("SELECT id, timezone FROM members WHERE id = ANY($1)", [removed]);
      const now = ctx.nowIso();
      const next = {
        title: body.title ?? m.title, start_at: new Date(s).toISOString(), end_at: new Date(e).toISOString(), timezone: tz, agenda: body.agenda ?? m.agenda ?? [], location: body.location === undefined ? m.location : body.location,
        online: body.online ?? m.online, recurrence: body.recurrence ?? m.recurrence, lobby_enabled: body.lobby_enabled ?? m.lobby_enabled
      };
      const version = Number(m.version) + 1;
      await ctx.tx(async (q) => {
        const r = await q.query(
          `UPDATE meetings SET title = $3, start_at = $4, end_at = $5, timezone = $6, agenda = $7, location = $8, online = $9, recurrence = $10, lobby_enabled = $11, file_ids = $12, document_ids = $13, updated_at = $14, version = version + 1
           WHERE id = $1 AND version = $2 RETURNING id`,
          [m.id, m.version, next.title, next.start_at, next.end_at, next.timezone, JSON.stringify(next.agenda), next.location, next.online, next.recurrence, next.lobby_enabled, fileIds, documentIds, now]
        );
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Cuộc họp vừa được người khác sửa. Tải lại trước khi lưu.");
        if (timeChanged) await q.query("UPDATE meeting_attendees SET response = 'pending', responded_at = NULL WHERE meeting_id = $1 AND member_id <> $2", [m.id, m.organizer_member_id]);
        for (const mid of added) {
          await q.query("INSERT INTO meeting_attendees (tenant_id, meeting_id, member_id, response, required) VALUES ($1,$2,$3,'pending',true) ON CONFLICT DO NOTHING", [ctx.tenant.id, m.id, mid]);
          if (m.room_conversation_id) await q.query("INSERT INTO conversation_members (id, tenant_id, conversation_id, member_id, role, joined_at, history_from_seq) VALUES ($1,$2,$3,$4,'member',$5,1) ON CONFLICT (conversation_id, member_id) DO UPDATE SET left_at = NULL, removed_by = NULL", [newId("cm"), ctx.tenant.id, m.room_conversation_id, mid, now]);
        }
        if (removed.length) {
          await q.query("DELETE FROM meeting_attendees WHERE meeting_id = $1 AND member_id = ANY($2)", [m.id, removed]);
          if (m.room_conversation_id) await q.query("UPDATE conversation_members SET left_at = $3, removed_by = $4 WHERE conversation_id = $1 AND member_id = ANY($2) AND left_at IS NULL", [m.room_conversation_id, removed, now, ctx.member.id]);
        }
        await ensureFileRefs(ctx, q, m.id, fileIds);
        const mm = { id: m.id, title: next.title, start_at: next.start_at, end_at: next.end_at };
        if (timeChanged || body.title || body.location !== undefined) await notifyByTz(ctx, q, mm, stay, { kind: "meeting.changed", title: timeChanged ? `Đổi lịch họp: ${next.title}` : `Cập nhật cuộc họp: ${next.title}`, body: (t) => `${t}${timeChanged ? " · Vui lòng phản hồi lại" : ""}`, link: `/meetings/${m.id}`, dedupe: `meeting.changed:${m.id}:v${version}` });
        await notifyByTz(ctx, q, mm, addedPeople, { kind: "meeting.invited", title: `Lời mời họp: ${next.title}`, body: (t) => `${t} · Chủ trì: ${ctx.member.display_name}`, link: `/meetings/${m.id}`, dedupe: `meeting.invited:${m.id}:v${version}` });
        await notifyByTz(ctx, q, mm, removedPeople, { kind: "meeting.removed", title: `Bạn không còn trong cuộc họp: ${next.title}`, body: () => `${ctx.member.display_name} đã cập nhật danh sách người tham dự`, link: `/calendar`, dedupe: `meeting.removed:${m.id}:v${version}` });
        await ctx.audit(q, { action: "meeting.update", object_type: "meeting", object_id: m.id, summary: `Sửa cuộc họp "${next.title}"${timeChanged ? " (đổi giờ)" : ""}`, before: { start_at: new Date(ms(m.start_at)).toISOString(), end_at: new Date(ms(m.end_at)).toISOString(), attendees: oldIds.length }, after: { start_at: next.start_at, end_at: next.end_at, attendees: newSet.length + 1 } });
        await ctx.outbox(q, { aggregate_type: "meeting", aggregate_id: m.id, aggregate_version: version, type: "meeting.updated", payload: { meeting_id: m.id, version, time_changed: timeChanged, added: added.length, removed: removed.length } });
      });
      await emitCardUpdated(ctx, "meeting", m.id, version);
      emitMeeting(ctx, m, [...oldIds, ...added], { kind: "updated", version });
      const detail = await meetingDetail(ctx, await requireMeeting(ctx, m.id));
      return { status: 200, body: { data: { ...detail, conflicts }, meta: ctx.meta({ warnings: conflicts.length ? [`Đã lưu dù trùng giờ với lịch của ${conflicts.length} người`] : [] }) } };
    }, { required: true })
  );

  /** Đồng ý / Có thể / Từ chối (cũng là endpoint của thẻ). Thẻ cũ sau khi đổi giờ → CARD_STALE. */
  app.post("/api/v1/meetings/:id/respond", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/respond", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ response: z.enum(["accepted", "tentative", "declined"]), expected_version: z.number().int().optional(), note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      const { m, me } = a;
      if (!me) throw new DomainError("NOT_FOUND");
      if (a.isHost) throw new DomainError("CONFLICT", "Người chủ trì không cần phản hồi lời mời");
      if (body.expected_version !== undefined && Number(body.expected_version) !== Number(m.version)) throw new DomainError("CARD_STALE", "Cuộc họp đã thay đổi (giờ hoặc trạng thái). Tải lại thẻ trước khi phản hồi.", { currentVersion: Number(m.version) });
      if (m.status !== "scheduled") throw new DomainError("CONFLICT", `Cuộc họp ${STATUS_LABEL[m.status].toLowerCase()}, không phản hồi được nữa`);
      const org = (await ctx.q<{ id: string; timezone: string }>("SELECT id, timezone FROM members WHERE id = $1", [m.organizer_member_id]))[0];
      await ctx.tx(async (q) => {
        await q.query("UPDATE meeting_attendees SET response = $3, responded_at = $4 WHERE meeting_id = $1 AND member_id = $2", [m.id, ctx.member.id, body.response, ctx.nowIso()]);
        if (body.response === "declined" && org) await notifyByTz(ctx, q, m, [org], { kind: "meeting.declined", title: `${ctx.member.display_name} từ chối: ${m.title}`, body: (t) => `${t}${body.note ? ` · ${body.note}` : ""}`, link: `/meetings/${m.id}`, dedupe: `meeting.declined:${m.id}:${ctx.member.id}:${ctx.nowIso()}` });
        await ctx.outbox(q, { aggregate_type: "meeting", aggregate_id: m.id, aggregate_version: Number(m.version), type: "meeting.responded", payload: { meeting_id: m.id, member_id: ctx.member.id, response: body.response } });
      });
      await emitCardUpdated(ctx, "meeting", m.id, Number(m.version));
      emitMeeting(ctx, m, a.attendees.map((x) => x.member_id), { kind: "response", member_id: ctx.member.id });
      return { status: 200, body: { data: { meeting_id: m.id, response: body.response, response_label: RESPONSE_LABEL[body.response], version: Number(m.version) }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Huỷ họp (AC09): thu hồi liên kết tham gia, cập nhật lịch và thẻ, thông báo người tham dự. */
  app.post("/api/v1/meetings/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/cancel", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ reason: z.string().trim().min(3, "Nhập lý do huỷ").max(500), expected_version: z.number().int() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireHost(a, "Chỉ người chủ trì được huỷ cuộc họp");
      const { m } = a;
      assertVersion(m.version, body.expected_version, "Cuộc họp");
      assertTransition("meeting", m.status, "cancelled");
      const recipients = await ctx.q<{ id: string; timezone: string }>("SELECT id, timezone FROM members WHERE id = ANY($1)", [a.attendees.map((x) => x.member_id)]);
      const version = Number(m.version) + 1;
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE meetings SET status = 'cancelled', cancelled_reason = $3, join_token = NULL, join_revoked_at = $4, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [m.id, m.version, body.reason, ctx.nowIso()]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Cuộc họp vừa thay đổi. Tải lại trước khi huỷ.");
        await q.query("UPDATE meeting_attendees SET lobby_at = NULL, admitted_at = NULL WHERE meeting_id = $1", [m.id]);
        await notifyByTz(ctx, q, m, recipients, { kind: "meeting.cancelled", title: `Đã huỷ cuộc họp: ${m.title}`, body: (t) => `${t} · Lý do: ${body.reason}`, link: `/meetings/${m.id}`, dedupe: `meeting.cancelled:${m.id}`, priority: "high" });
        await ctx.audit(q, { action: "meeting.cancel", object_type: "meeting", object_id: m.id, summary: `Huỷ cuộc họp "${m.title}", thu hồi liên kết tham gia`, reason: body.reason, before: { status: m.status }, after: { status: "cancelled" } });
        await ctx.outbox(q, { aggregate_type: "meeting", aggregate_id: m.id, aggregate_version: version, type: "meeting.cancelled", payload: { meeting_id: m.id, version } });
      });
      await emitCardUpdated(ctx, "meeting", m.id, version);
      emitMeeting(ctx, m, a.attendees.map((x) => x.member_id), { kind: "cancelled", version });
      return { status: 200, body: { data: await meetingDetail(ctx, await requireMeeting(ctx, m.id)), meta: ctx.meta() } };
    }, { required: true })
  );
}

export type { AttendeeRow };
