/**
 * Route nhóm G4: Lịch (M21), Tạo cuộc họp + sảnh chờ (M22), Phòng họp (M23), Biên bản (M24), Mobile họp (M37).
 * Đăng ký thẻ "meeting" cho chat và việc định kỳ nhắc họp trước 15 phút.
 */
import type { FastifyInstance } from "fastify";
import { registerSchedulerTick, type RuntimeDeps } from "@taki/runtime";
import type { ServerDeps } from "../../server";
import { registerCardResolver } from "../../lib/cards";
import { notify } from "../../lib/notify";
import { realtime } from "../../realtime";
import { isValidTz, localTime, meetingCards } from "./g4-lib";
import * as calendar from "./g4-calendar";
import * as meetings from "./g4-meetings";
import * as room from "./g4-room";
import * as minutes from "./g4-minutes";

registerCardResolver("meeting", meetingCards);

const REMIND_MINUTES = 15;

/**
 * Nhắc họp trước 15 phút (notify category calendar, chống lặp theo cuộc họp + giờ bắt đầu) và tự kết thúc phòng họp
 * bị bỏ quên (đang diễn ra, quá giờ 30 phút mà không còn ai trong phòng, hoặc quá giờ 2 tiếng).
 */
export async function meetingTick(deps: Pick<RuntimeDeps, "db" | "clock">): Promise<void> {
  const now = deps.clock.now().getTime();
  const nowIso = new Date(now).toISOString();
  const tenants = (await deps.db.system.query<{ id: string; timezone: string }>("SELECT id, timezone FROM tenants WHERE status = 'active'")).rows;
  for (const t of tenants) {
    await deps.db.tenantTx(t.id, async (q) => {
      const due = (await q.query<{ id: string; title: string; start_at: Date; end_at: Date }>("SELECT id, title, start_at, end_at FROM meetings WHERE status IN ('scheduled','live') AND start_at > $1 AND start_at <= $2", [nowIso, new Date(now + REMIND_MINUTES * 60_000).toISOString()])).rows;
      for (const m of due) {
        const att = (await q.query<{ member_id: string; timezone: string }>("SELECT a.member_id, mb.timezone FROM meeting_attendees a JOIN members mb ON mb.id = a.member_id WHERE a.meeting_id = $1 AND a.response <> 'declined' AND mb.status = 'active'", [m.id])).rows;
        const byTz = new Map<string, string[]>();
        for (const a of att) {
          const tz = isValidTz(a.timezone) ? a.timezone : t.timezone;
          if (!byTz.has(tz)) byTz.set(tz, []);
          byTz.get(tz)!.push(a.member_id);
        }
        const mins = Math.max(1, Math.round((new Date(m.start_at).getTime() - now) / 60_000));
        for (const [tz, ids] of byTz) {
          await notify(q, {
            tenant_id: t.id, member_ids: ids, category: "calendar", kind: "meeting.reminder", title: `Sắp họp: ${m.title}`, body: `Bắt đầu sau khoảng ${mins} phút · ${localTime(m.start_at, m.end_at, tz).text}`,
            link: `/meetings/${m.id}/lobby`, object_type: "meeting", object_id: m.id, actor_member_id: null, priority: "high", dedupe_key: `meeting.reminder:${m.id}:${new Date(m.start_at).toISOString()}`, at: nowIso
          });
        }
      }
      const stale = (await q.query<{ id: string }>(
        `UPDATE meetings m SET status = 'ended', ended_at = $1, recording_enabled = false, recording_stopped_at = CASE WHEN m.recording_enabled THEN $1::timestamptz ELSE m.recording_stopped_at END, updated_at = $1, version = m.version + 1
         WHERE m.status = 'live' AND (m.end_at < $2 AND NOT EXISTS (SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = m.id AND a.joined_at IS NOT NULL AND (a.left_at IS NULL OR a.left_at < a.joined_at)) OR m.end_at < $3)
         RETURNING m.id`,
        [nowIso, new Date(now - 30 * 60_000).toISOString(), new Date(now - 120 * 60_000).toISOString()]
      )).rows;
      if (stale.length) {
        const sid = stale.map((s) => s.id);
        await q.query("UPDATE meeting_recordings SET ended_at = $2, duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM ($2::timestamptz - started_at))::int) WHERE meeting_id = ANY($1) AND ended_at IS NULL", [sid, nowIso]);
        await q.query("UPDATE meeting_attendees SET left_at = $2, presenting = false, hand_raised_at = NULL WHERE meeting_id = ANY($1) AND joined_at IS NOT NULL AND (left_at IS NULL OR left_at < joined_at)", [sid, nowIso]);
        const who = (await q.query<{ meeting_id: string; member_id: string }>("SELECT meeting_id, member_id FROM meeting_attendees WHERE meeting_id = ANY($1)", [sid])).rows;
        for (const id of sid) realtime.publish(t.id, who.filter((w) => w.meeting_id === id).map((w) => w.member_id), { type: "meeting.updated", data: { id, meeting_id: id, kind: "ended" }, at: nowIso });
      }
    });
  }
}

registerSchedulerTick((deps) => meetingTick(deps));

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await calendar.register(app);
  await meetings.register(app);
  await room.register(app);
  await minutes.register(app);
}
