/**
 * Sảnh chờ và phòng họp (M22 bước 2, M23, M37): kiểm tra thiết bị, chủ trì cho vào, tham gia, trạng thái mic/cam/giơ tay,
 * quyền trình bày, ghi hình (AC10), rời phòng, kết thúc.
 * - Ghi hình tắt mặc định; bật thì mọi người trong phòng được thông báo (recording_consents 'notified'),
 *   người vào sau phải xác nhận đã biết cuộc họp đang ghi trước khi vào (join { acknowledge_recording: true }).
 * - Hội thoại chat của phòng: conversations kind 'meeting' (thành viên = người tham dự), UI dùng API tin nhắn của G1.
 * - Âm thanh/hình ảnh giữa các máy cần hạ tầng media (SFU) chưa kết nối; server chỉ giữ trạng thái phòng.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, newId } from "@taki/domain";
import type { Queryable } from "@taki/db";
import { sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { appendMessage, emitCardUpdated } from "../../lib/messages";
import type { Ctx } from "../../context";
import { emitMeeting, inRoom, joinState, localTime, ms, requireHost, requireMeeting, STATUS_LABEL, viewerTz, waitingInLobby, type AttendeeRow, type MeetingAccess, type MeetingRow } from "./g4-lib";

const zDevice = z.enum(["ok", "denied", "missing", "error", "unknown", "skipped"]);

function recordingNotice(m: MeetingRow, byName: string | null) {
  if (!m.recording_enabled) return null;
  return {
    started_at: m.recording_started_at ? new Date(ms(m.recording_started_at)).toISOString() : null,
    by: byName,
    text: "Cuộc họp đang được ghi hình và ghi âm. Bản ghi, transcript và biên bản chỉ người tham dự được xem theo chính sách lưu trữ của doanh nghiệp. Xác nhận để vào phòng."
  };
}

/** Tạo hội thoại chat của phòng (kind 'meeting') khi cần; thành viên = người tham dự. Gọi trong transaction. */
async function ensureRoomConversation(ctx: Ctx, q: Queryable, m: MeetingRow, attendeeIds: string[]): Promise<string> {
  if (m.room_conversation_id) return m.room_conversation_id;
  const cid = newId("cv");
  const now = ctx.nowIso();
  const claimed = await q.query("UPDATE meetings SET room_conversation_id = $2 WHERE id = $1 AND room_conversation_id IS NULL RETURNING id", [m.id, cid]);
  if (!claimed.rows.length) {
    const cur = (await q.query<{ room_conversation_id: string }>("SELECT room_conversation_id FROM meetings WHERE id = $1", [m.id])).rows[0];
    m.room_conversation_id = cur.room_conversation_id;
    return cur.room_conversation_id;
  }
  await q.query(
    `INSERT INTO conversations (id, tenant_id, kind, name, description, owner_member_id, history_policy, status, meeting_id, policy, allow_guests, last_seq, created_by, created_at, updated_at, version)
     VALUES ($1,$2,'meeting',$3,$4,$5,'full','active',$6,$7,true,0,$5,$8,$8,1)`,
    [cid, ctx.tenant.id, m.title.slice(0, 120), "Trò chuyện trong phòng họp", m.organizer_member_id, m.id, JSON.stringify({ add_member: ["owner"], remove_member: ["owner"], edit_info: ["owner"], pin: ["owner", "admin", "member"], create_card: ["owner", "admin", "member"], announce_all: ["owner"], archive: ["owner"] }), now]
  );
  for (const mid of attendeeIds) {
    await q.query("INSERT INTO conversation_members (id, tenant_id, conversation_id, member_id, role, joined_at, history_from_seq) VALUES ($1,$2,$3,$4,$5,$6,1) ON CONFLICT (conversation_id, member_id) DO NOTHING", [newId("cm"), ctx.tenant.id, cid, mid, mid === m.organizer_member_id ? "owner" : "member", now]);
  }
  m.room_conversation_id = cid;
  return cid;
}

async function systemNote(ctx: Ctx, q: Queryable, m: MeetingRow, body: string) {
  if (!m.room_conversation_id) return;
  await appendMessage(ctx, q, { conversation_id: m.room_conversation_id, sender_member_id: null, kind: "system", body });
}

/** Trạng thái phòng theo người xem. */
async function roomView(ctx: Ctx, a: MeetingAccess) {
  const { m, attendees, me, isHost } = a;
  const now = ctx.now().getTime();
  const people = await membersLite(ctx, [m.organizer_member_id, m.recording_by, ...attendees.map((x) => x.member_id)]);
  const js = joinState(m, now);
  // in_room: đang trong phòng; waiting: đang chờ chủ trì; ready: vào thẳng được; lobby_required: cần vào sảnh chờ trước
  const myState = !me ? "not_invited" : inRoom(me) ? "in_room" : waitingInLobby(m, me) ? "waiting" : me.admitted_at || !m.lobby_enabled || isHost ? "ready" : "lobby_required";
  const participants = attendees
    .map((x) => ({
      member: lite(people, x.member_id),
      member_id: x.member_id,
      is_host: x.member_id === m.organizer_member_id,
      response: x.response,
      in_room: inRoom(x),
      waiting: waitingInLobby(m, x),
      mic_on: inRoom(x) ? x.mic_on : false,
      cam_on: inRoom(x) ? x.cam_on && !x.audio_only : false,
      audio_only: x.audio_only,
      hand_raised_at: inRoom(x) && x.hand_raised_at ? new Date(ms(x.hand_raised_at)).toISOString() : null,
      presenting: inRoom(x) && x.presenting,
      can_present: x.can_present || x.member_id === m.organizer_member_id,
      joined_at: x.joined_at ? new Date(ms(x.joined_at)).toISOString() : null
    }))
    .sort((p, q2) => Number(q2.in_room) - Number(p.in_room) || Number(q2.is_host) - Number(p.is_host) || (p.member?.display_name ?? "").localeCompare(q2.member?.display_name ?? "", "vi"));
  const presenter = participants.find((p) => p.presenting) ?? null;
  return {
    meeting: {
      id: m.id, title: m.title, status: m.status, status_label: STATUS_LABEL[m.status], version: Number(m.version), start_at: new Date(ms(m.start_at)).toISOString(), end_at: new Date(ms(m.end_at)).toISOString(),
      local: localTime(m.start_at, m.end_at, viewerTz(ctx)), agenda: m.agenda ?? [], location: m.location, online: m.online, lobby_enabled: m.lobby_enabled,
      organizer: lite(people, m.organizer_member_id), started_at: m.started_at ? new Date(ms(m.started_at)).toISOString() : null, file_ids: m.file_ids ?? []
    },
    join: { open: js.open, reason: js.reason },
    is_host: isHost,
    can_record: (isHost || ctx.has("meeting.record")) && m.status === "live",
    me: me
      ? {
          state: myState,
          mic_on: me.mic_on, cam_on: me.cam_on, audio_only: me.audio_only, hand_raised: Boolean(me.hand_raised_at), presenting: inRoom(me) && me.presenting,
          can_present: me.can_present || isHost, recording_acknowledged: Boolean(me.recording_notified_at && m.recording_started_at && ms(me.recording_notified_at) >= ms(m.recording_started_at)),
          lobby_at: me.lobby_at ? new Date(ms(me.lobby_at)).toISOString() : null, admitted: Boolean(me.admitted_at) || isHost || !m.lobby_enabled
        }
      : null,
    recording: { on: m.recording_enabled, started_at: m.recording_started_at && m.recording_enabled ? new Date(ms(m.recording_started_at)).toISOString() : null, by: lite(people, m.recording_by), notice: recordingNotice(m, lite(people, m.recording_by)?.display_name ?? null) },
    participants,
    counts: { invited: attendees.length, in_room: participants.filter((p) => p.in_room).length, waiting: participants.filter((p) => p.waiting).length, hands: participants.filter((p) => p.hand_raised_at).length },
    presenter: presenter ? { member_id: presenter.member_id, member: presenter.member } : null,
    room_conversation_id: m.room_conversation_id,
    media: { sfu_connected: false, note: "Bản demo: âm thanh và hình ảnh của người khác cần hạ tầng media chuyên dụng (SFU) chưa kết nối. Camera, micro và chia sẻ màn hình chạy trên máy của bạn." },
    server_now: new Date(now).toISOString()
  };
}

function requireAttendee(a: MeetingAccess): AttendeeRow {
  if (!a.me) throw new DomainError("NOT_FOUND");
  return a.me;
}

function requireInRoom(a: MeetingAccess): AttendeeRow {
  const me = requireAttendee(a);
  if (!inRoom(me)) throw new DomainError("CONFLICT", "Bạn chưa ở trong phòng họp");
  return me;
}

const ids = (a: MeetingAccess) => a.attendees.map((x) => x.member_id);

export async function register(app: FastifyInstance) {
  app.get("/api/v1/meetings/:id/room", async (req, reply) => {
    const ctx = req.ctx;
    const a = await requireMeeting(ctx, (req.params as { id: string }).id);
    return sendOk(reply, await roomView(ctx, a), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  /** Vào sảnh chờ: ghi kết quả kiểm tra thiết bị (nhật ký) và lựa chọn bật mic/cam khi vào. */
  app.post("/api/v1/meetings/:id/lobby", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/lobby", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({
        device: z.strictObject({ mic: zDevice, camera: zDevice, mic_label: z.string().max(120).nullable().optional(), camera_label: z.string().max(120).nullable().optional(), speaker: zDevice.optional() }).optional(),
        mic_on: z.boolean().optional(),
        cam_on: z.boolean().optional(),
        audio_only: z.boolean().optional()
      }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      const me = requireAttendee(a);
      const js = joinState(a.m, ctx.now().getTime());
      if (!js.open) throw new DomainError("CONFLICT", js.reason ?? "Không vào được sảnh chờ");
      const dev = body.device ?? { mic: "unknown" as const, camera: "unknown" as const };
      const camOn = body.audio_only ? false : (body.cam_on ?? false) && dev.camera === "ok";
      const micOn = (body.mic_on ?? false) && dev.mic === "ok";
      await ctx.tx(async (q) => {
        await q.query("UPDATE meeting_attendees SET lobby_at = CASE WHEN joined_at IS NOT NULL AND (left_at IS NULL OR left_at < joined_at) THEN lobby_at ELSE $3 END, mic_on = $4, cam_on = $5, audio_only = $6 WHERE meeting_id = $1 AND member_id = $2", [a.m.id, me.member_id, ctx.nowIso(), micOn, camOn, Boolean(body.audio_only)]);
        await ctx.audit(q, { action: "meeting.lobby_check", object_type: "meeting", object_id: a.m.id, summary: `Kiểm tra thiết bị trước họp: micro ${dev.mic}, camera ${dev.camera}`, after: { mic: dev.mic, camera: dev.camera, speaker: dev.speaker ?? null } });
      });
      emitMeeting(ctx, a.m, [a.m.organizer_member_id, ctx.member.id], { kind: "lobby", member_id: ctx.member.id });
      const fresh = await requireMeeting(ctx, a.m.id);
      return { status: 200, body: { data: { device: dev, ...(await roomView(ctx, fresh)) }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Chủ trì cho người trong sảnh chờ vào phòng. */
  app.post("/api/v1/meetings/:id/admit", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/admit", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ member_id: z.string().max(80).optional(), all: z.boolean().optional() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireHost(a, "Chỉ người chủ trì cho người khác vào phòng");
      const targets = body.all ? a.attendees.filter((x) => waitingInLobby(a.m, x)).map((x) => x.member_id) : body.member_id ? [body.member_id] : [];
      if (!targets.length) throw new DomainError("VALIDATION_FAILED", "Chọn người cần cho vào", { fieldErrors: { member_id: "Bắt buộc" } });
      for (const t of targets) if (!a.attendees.some((x) => x.member_id === t)) throw new DomainError("NOT_FOUND", "Người này không có trong danh sách tham dự");
      await ctx.tx(async (q) => {
        await q.query("UPDATE meeting_attendees SET admitted_at = $3 WHERE meeting_id = $1 AND member_id = ANY($2)", [a.m.id, targets, ctx.nowIso()]);
        await ctx.audit(q, { action: "meeting.admit", object_type: "meeting", object_id: a.m.id, summary: `Cho ${targets.length} người vào phòng họp` });
      });
      emitMeeting(ctx, a.m, ids(a), { kind: "admitted", member_ids: targets });
      return { status: 200, body: { data: { admitted: targets }, meta: ctx.meta() } };
    }, { required: true })
  );

  /**
   * Tham gia phòng: sảnh chờ tắt, đã được duyệt hoặc là chủ trì. Đang ghi hình mà chưa xác nhận → 409 kèm recording_notice.
   * Người đầu tiên vào chuyển cuộc họp sang "Đang diễn ra".
   */
  app.post("/api/v1/meetings/:id/join", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/join", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ acknowledge_recording: z.boolean().optional(), mic_on: z.boolean().optional(), cam_on: z.boolean().optional(), audio_only: z.boolean().optional(), expected_version: z.number().int().optional() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      const me = requireAttendee(a);
      const { m } = a;
      const js = joinState(m, ctx.now().getTime());
      if (!js.open) throw new DomainError("CONFLICT", js.reason ?? "Không tham gia được cuộc họp", { context: { reason: m.status === "cancelled" ? "cancelled" : "closed" } });
      const admitted = a.isHost || !m.lobby_enabled || Boolean(me.admitted_at) || inRoom(me);
      if (!admitted) {
        if (!me.lobby_at) await ctx.tx((q) => q.query("UPDATE meeting_attendees SET lobby_at = $3 WHERE meeting_id = $1 AND member_id = $2", [m.id, me.member_id, ctx.nowIso()]));
        emitMeeting(ctx, m, [m.organizer_member_id], { kind: "lobby", member_id: ctx.member.id });
        throw new DomainError("CONFLICT", "Đang chờ người chủ trì cho vào phòng", { context: { reason: "waiting_lobby" } });
      }
      const recBy = m.recording_by ? (await membersLite(ctx, [m.recording_by])).get(m.recording_by)?.display_name ?? null : null;
      const acknowledged = Boolean(me.recording_notified_at && m.recording_started_at && ms(me.recording_notified_at) >= ms(m.recording_started_at));
      if (m.recording_enabled && !acknowledged && !body.acknowledge_recording) {
        throw new DomainError("CONFLICT", "Cuộc họp đang được ghi hình. Xác nhận đã biết trước khi vào phòng.", { context: { reason: "recording_ack_required", recording_notice: recordingNotice(m, recBy) } });
      }
      const now = ctx.nowIso();
      const goLive = m.status === "scheduled";
      if (goLive) assertTransition("meeting", m.status, "live");
      await ctx.tx(async (q) => {
        if (goLive) await q.query("UPDATE meetings SET status = 'live', started_at = COALESCE(started_at, $2), updated_at = $2, version = version + 1 WHERE id = $1 AND status = 'scheduled'", [m.id, now]);
        const cid = await ensureRoomConversation(ctx, q, m, ids(a));
        await q.query("INSERT INTO conversation_members (id, tenant_id, conversation_id, member_id, role, joined_at, history_from_seq) VALUES ($1,$2,$3,$4,'member',$5,1) ON CONFLICT (conversation_id, member_id) DO UPDATE SET left_at = NULL", [newId("cm"), ctx.tenant.id, cid, ctx.member.id, now]);
        const wasIn = inRoom(me);
        await q.query(
          `UPDATE meeting_attendees SET joined_at = CASE WHEN $7 THEN joined_at ELSE $3 END, lobby_at = COALESCE(lobby_at, $3), mic_on = COALESCE($4, mic_on), cam_on = COALESCE($5, cam_on), audio_only = COALESCE($6, audio_only),
           response = CASE WHEN response = 'pending' THEN 'accepted' ELSE response END WHERE meeting_id = $1 AND member_id = $2`,
          [m.id, me.member_id, now, body.mic_on ?? null, body.audio_only ? false : body.cam_on ?? null, body.audio_only ?? null, wasIn]
        );
        if (m.recording_enabled && !acknowledged) {
          await q.query("UPDATE meeting_attendees SET recording_notified_at = $3 WHERE meeting_id = $1 AND member_id = $2", [m.id, me.member_id, now]);
          await q.query("INSERT INTO recording_consents (id, tenant_id, meeting_id, member_id, event, at) VALUES ($1,$2,$3,$4,'notified',$5), ($6,$2,$3,$4,'consented',$5)", [newId("rcs"), ctx.tenant.id, m.id, me.member_id, now, newId("rcs")]);
        }
        if (!wasIn) await systemNote(ctx, q, m, `${ctx.member.display_name} đã vào phòng họp`);
        if (goLive) {
          await ctx.audit(q, { action: "meeting.start", object_type: "meeting", object_id: m.id, summary: `Bắt đầu cuộc họp "${m.title}"`, before: { status: "scheduled" }, after: { status: "live" } });
          await ctx.outbox(q, { aggregate_type: "meeting", aggregate_id: m.id, aggregate_version: Number(m.version) + 1, type: "meeting.started", payload: { meeting_id: m.id } });
        }
      });
      if (goLive) await emitCardUpdated(ctx, "meeting", m.id, Number(m.version) + 1);
      emitMeeting(ctx, m, ids(a), { kind: "joined", member_id: ctx.member.id });
      return { status: 200, body: { data: await roomView(ctx, await requireMeeting(ctx, m.id)), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Bật/tắt micro, camera, chế độ chỉ âm thanh, giơ tay của chính mình. */
  app.post("/api/v1/meetings/:id/room/state", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/room/state", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ mic_on: z.boolean().optional(), cam_on: z.boolean().optional(), audio_only: z.boolean().optional(), hand_raised: z.boolean().optional() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      const me = requireInRoom(a);
      const audioOnly = body.audio_only ?? me.audio_only;
      const camOn = audioOnly ? false : body.cam_on ?? me.cam_on;
      const hand = body.hand_raised === undefined ? me.hand_raised_at : body.hand_raised ? me.hand_raised_at ?? ctx.nowIso() : null;
      await ctx.tx((q) => q.query("UPDATE meeting_attendees SET mic_on = $3, cam_on = $4, audio_only = $5, hand_raised_at = $6 WHERE meeting_id = $1 AND member_id = $2", [a.m.id, me.member_id, body.mic_on ?? me.mic_on, camOn, audioOnly, hand]));
      emitMeeting(ctx, a.m, ids(a), { kind: "state", member_id: ctx.member.id });
      return { status: 200, body: { data: { mic_on: body.mic_on ?? me.mic_on, cam_on: camOn, audio_only: audioOnly, hand_raised: Boolean(hand) }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Phản ứng nhanh (chỉ phát thời gian thực, không lưu). */
  app.post("/api/v1/meetings/:id/react", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/react", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ emoji: z.enum(["👍", "👏", "❤️", "😄", "🎉", "🤔"]) }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireInRoom(a);
      emitMeeting(ctx, a.m, ids(a), { kind: "reaction", member_id: ctx.member.id, emoji: body.emoji, name: ctx.member.display_name });
      return { status: 200, body: { data: { emoji: body.emoji }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Trình bày màn hình: chỉ người có quyền trình bày hoặc chủ trì; mỗi lúc một người trình bày. */
  app.post("/api/v1/meetings/:id/present", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/present", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ on: z.boolean() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      const me = requireInRoom(a);
      if (body.on && !a.isHost && !me.can_present) throw new DomainError("SCOPE_DENIED", "Bạn chưa được chủ trì cấp quyền trình bày");
      await ctx.tx(async (q) => {
        if (body.on) await q.query("UPDATE meeting_attendees SET presenting = (member_id = $2) WHERE meeting_id = $1", [a.m.id, me.member_id]);
        else await q.query("UPDATE meeting_attendees SET presenting = false WHERE meeting_id = $1 AND member_id = $2", [a.m.id, me.member_id]);
        await systemNote(ctx, q, a.m, body.on ? `${ctx.member.display_name} bắt đầu trình bày màn hình` : `${ctx.member.display_name} đã dừng trình bày`);
      });
      emitMeeting(ctx, a.m, ids(a), { kind: "presenting", member_id: ctx.member.id, on: body.on });
      return { status: 200, body: { data: { presenting: body.on }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Chủ trì cấp/thu quyền trình bày. Thu quyền khi người đó đang trình bày → dừng trình bày. */
  app.post("/api/v1/meetings/:id/permissions", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/permissions", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ member_id: z.string().max(80), can_present: z.boolean() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireHost(a, "Chỉ người chủ trì quản lý quyền trình bày");
      if (body.member_id === a.m.organizer_member_id) throw new DomainError("CONFLICT", "Người chủ trì luôn có quyền trình bày");
      if (!a.attendees.some((x) => x.member_id === body.member_id)) throw new DomainError("NOT_FOUND", "Người này không có trong danh sách tham dự");
      await ctx.tx(async (q) => {
        await q.query("UPDATE meeting_attendees SET can_present = $3, presenting = CASE WHEN $3 THEN presenting ELSE false END WHERE meeting_id = $1 AND member_id = $2", [a.m.id, body.member_id, body.can_present]);
        await ctx.audit(q, { action: body.can_present ? "meeting.grant_present" : "meeting.revoke_present", object_type: "meeting", object_id: a.m.id, summary: `${body.can_present ? "Cấp" : "Thu"} quyền trình bày`, after: { member_id: body.member_id, can_present: body.can_present } });
      });
      emitMeeting(ctx, a.m, ids(a), { kind: "permissions", member_id: body.member_id });
      return { status: 200, body: { data: { member_id: body.member_id, can_present: body.can_present }, meta: ctx.meta() } };
    }, { required: true })
  );

  /**
   * Bật/tắt ghi hình (AC10): chủ trì hoặc người có quyền meeting.record, chỉ khi đang họp. Bật → mọi người đang trong phòng
   * được thông báo và ghi sự kiện 'notified'; người vào sau phải xác nhận trước khi vào.
   */
  app.post("/api/v1/meetings/:id/recording", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/recording", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ on: z.boolean() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireAttendee(a);
      if (!a.isHost && !ctx.has("meeting.record")) throw new DomainError("SCOPE_DENIED", "Chỉ người chủ trì hoặc người có quyền ghi hình được bật ghi hình");
      const { m } = a;
      if (m.status !== "live") throw new DomainError("CONFLICT", "Chỉ ghi hình khi cuộc họp đang diễn ra");
      requireInRoom(a);
      if (Boolean(m.recording_enabled) === body.on) return { status: 200, body: { data: await roomView(ctx, a), meta: ctx.meta({ warnings: [body.on ? "Cuộc họp đã đang ghi hình" : "Ghi hình đã tắt"] }) } };
      const now = ctx.nowIso();
      const present = a.attendees.filter((x) => inRoom(x)).map((x) => x.member_id);
      await ctx.tx(async (q) => {
        if (body.on) {
          await q.query("UPDATE meetings SET recording_enabled = true, recording_started_at = $2, recording_stopped_at = NULL, recording_by = $3, updated_at = $2 WHERE id = $1", [m.id, now, ctx.member.id]);
          await q.query("INSERT INTO meeting_recordings (id, tenant_id, meeting_id, started_at, access, retention_until, has_transcript, created_at) VALUES ($1,$2,$3,$4,'attendees',$5,false,$4)", [newId("rec"), ctx.tenant.id, m.id, now, new Date(ctx.now().getTime() + 183 * 86_400_000).toISOString().slice(0, 10)]);
          if (present.length) {
            await q.query("UPDATE meeting_attendees SET recording_notified_at = $3 WHERE meeting_id = $1 AND member_id = ANY($2)", [m.id, present, now]);
            for (const mid of present) await q.query("INSERT INTO recording_consents (id, tenant_id, meeting_id, member_id, event, at) VALUES ($1,$2,$3,$4,'notified',$5)", [newId("rcs"), ctx.tenant.id, m.id, mid, now]);
          }
          await systemNote(ctx, q, m, `${ctx.member.display_name} đã bật ghi hình. Mọi người trong phòng đã được thông báo.`);
        } else {
          await q.query("UPDATE meetings SET recording_enabled = false, recording_stopped_at = $2, updated_at = $2 WHERE id = $1", [m.id, now]);
          await q.query("UPDATE meeting_recordings SET ended_at = $2, duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM ($2::timestamptz - started_at))::int) WHERE meeting_id = $1 AND ended_at IS NULL", [m.id, now]);
          await systemNote(ctx, q, m, `${ctx.member.display_name} đã tắt ghi hình`);
        }
        await ctx.audit(q, { action: body.on ? "meeting.recording_start" : "meeting.recording_stop", object_type: "meeting", object_id: m.id, summary: `${body.on ? "Bật" : "Tắt"} ghi hình cuộc họp "${m.title}"${body.on ? `, thông báo ${present.length} người trong phòng` : ""}` });
        await ctx.outbox(q, { aggregate_type: "meeting", aggregate_id: m.id, aggregate_version: Number(m.version), type: body.on ? "meeting.recording_started" : "meeting.recording_stopped", payload: { meeting_id: m.id, notified: present.length } });
      });
      emitMeeting(ctx, m, ids(a), { kind: "recording", on: body.on });
      await emitCardUpdated(ctx, "meeting", m.id, Number(m.version));
      return { status: 200, body: { data: await roomView(ctx, await requireMeeting(ctx, m.id)), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/meetings/:id/leave", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/leave", async () => {
      const ctx = req.ctx;
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      const me = requireAttendee(a);
      if (inRoom(me) || me.lobby_at) {
        await ctx.tx(async (q) => {
          await q.query("UPDATE meeting_attendees SET left_at = $3, presenting = false, hand_raised_at = NULL, mic_on = false, cam_on = false WHERE meeting_id = $1 AND member_id = $2", [a.m.id, me.member_id, ctx.nowIso()]);
          if (inRoom(me) && a.m.recording_enabled) await q.query("INSERT INTO recording_consents (id, tenant_id, meeting_id, member_id, event, at) VALUES ($1,$2,$3,$4,'left',$5)", [newId("rcs"), ctx.tenant.id, a.m.id, me.member_id, ctx.nowIso()]);
          if (inRoom(me)) await systemNote(ctx, q, a.m, `${ctx.member.display_name} đã rời phòng họp`);
        });
        emitMeeting(ctx, a.m, ids(a), { kind: "left", member_id: ctx.member.id });
      }
      return { status: 200, body: { data: { left: true, meeting_status: a.m.status }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Chủ trì kết thúc cuộc họp cho mọi người (dừng ghi hình nếu đang ghi). */
  app.post("/api/v1/meetings/:id/end", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/end", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ expected_version: z.number().int().optional() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireHost(a, "Chỉ người chủ trì được kết thúc cuộc họp");
      const { m } = a;
      if (body.expected_version !== undefined && Number(body.expected_version) !== Number(m.version)) throw new DomainError("VERSION_CONFLICT", "Cuộc họp vừa thay đổi. Tải lại trước khi kết thúc.", { currentVersion: Number(m.version) });
      assertTransition("meeting", m.status, "ended");
      const now = ctx.nowIso();
      const version = Number(m.version) + 1;
      await ctx.tx(async (q) => {
        await systemNote(ctx, q, m, `${ctx.member.display_name} đã kết thúc cuộc họp`);
        await q.query("UPDATE meetings SET status = 'ended', ended_at = $2, started_at = COALESCE(started_at, $2), recording_enabled = false, recording_stopped_at = CASE WHEN recording_enabled THEN $2::timestamptz ELSE recording_stopped_at END, updated_at = $2, version = version + 1 WHERE id = $1", [m.id, now]);
        await q.query("UPDATE meeting_recordings SET ended_at = $2, duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM ($2::timestamptz - started_at))::int) WHERE meeting_id = $1 AND ended_at IS NULL", [m.id, now]);
        await q.query("UPDATE meeting_attendees SET left_at = $2, presenting = false, hand_raised_at = NULL, mic_on = false, cam_on = false WHERE meeting_id = $1 AND joined_at IS NOT NULL AND (left_at IS NULL OR left_at < joined_at)", [m.id, now]);
        await ctx.audit(q, { action: "meeting.end", object_type: "meeting", object_id: m.id, summary: `Kết thúc cuộc họp "${m.title}"`, before: { status: m.status }, after: { status: "ended" } });
        await ctx.outbox(q, { aggregate_type: "meeting", aggregate_id: m.id, aggregate_version: version, type: "meeting.ended", payload: { meeting_id: m.id, version } });
      });
      await emitCardUpdated(ctx, "meeting", m.id, version);
      emitMeeting(ctx, m, ids(a), { kind: "ended", version });
      return { status: 200, body: { data: { meeting_id: m.id, status: "ended", version }, meta: ctx.meta() } };
    }, { required: true })
  );
}
