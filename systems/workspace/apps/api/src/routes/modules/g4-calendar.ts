/**
 * M21 Lịch làm việc: ngày/tuần/tháng theo múi giờ người xem; cuộc họp, việc đến hạn (của tôi), sự kiện cá nhân.
 * Lịch nhóm/công ty và rảnh/bận KHÔNG lộ tên lịch riêng tư hay cuộc họp người xem không được mời (chỉ hiện "Bận").
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { localParts, newId } from "@taki/domain";
import { sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite, type MemberLite } from "../../lib/common";
import type { Ctx } from "../../context";
import { busyFor, busyLabel, dmyLocal, gmtLabel, isValidTz, ms, occurrences, rangeFor, RESPONSE_LABEL, STATUS_LABEL, viewerTz, type MeetingRow } from "./g4-lib";

export interface CalItem {
  key: string;
  id: string;
  kind: "meeting" | "event" | "task" | "busy";
  title: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  status: string | null;
  status_label: string | null;
  response: string | null;
  response_label: string | null;
  color: string;
  location: string | null;
  online: boolean | null;
  href: string | null;
  is_private: boolean;
  owner_id: string | null;
  occurrence_index: number;
  is_host: boolean;
}

const zIsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");
const zIso = z.string().max(40).refine((v) => /T/.test(v) && !Number.isNaN(Date.parse(v)), "Thời điểm không hợp lệ (ISO 8601)");

function meetingColor(m: { status: string }, response: string | null): string {
  if (m.status === "cancelled") return "cancelled";
  if (m.status === "ended") return "ended";
  if (response === "declined") return "declined";
  if (response === "pending" || response === "tentative") return "tentative";
  return "meeting";
}

async function myMeetingItems(ctx: Ctx, from: number, to: number, opts: { includeCancelled: boolean }): Promise<CalItem[]> {
  const rows = await ctx.q<MeetingRow & { response: string }>(
    `SELECT m.*, a.response FROM meetings m JOIN meeting_attendees a ON a.meeting_id = m.id AND a.member_id = $1
     WHERE m.start_at < $3 AND (m.end_at > $2 OR m.recurrence <> 'none') ${opts.includeCancelled ? "" : "AND m.status <> 'cancelled'"}`,
    [ctx.member.id, new Date(from).toISOString(), new Date(to).toISOString()]
  );
  const out: CalItem[] = [];
  for (const m of rows) {
    const occ = m.status === "cancelled" ? (ms(m.start_at) < to && ms(m.end_at) > from ? [{ start: ms(m.start_at), end: ms(m.end_at), index: 0 }] : []) : occurrences(m, from, to);
    for (const o of occ) {
      out.push({
        key: `${m.id}:${o.index}`, id: m.id, kind: "meeting", title: m.title, start_at: new Date(o.start).toISOString(), end_at: new Date(o.end).toISOString(), all_day: false,
        status: m.status, status_label: STATUS_LABEL[m.status], response: m.response, response_label: RESPONSE_LABEL[m.response] ?? null, color: meetingColor(m, m.response),
        location: m.location, online: m.online, href: `/meetings/${m.id}`, is_private: false, owner_id: m.organizer_member_id, occurrence_index: o.index, is_host: m.organizer_member_id === ctx.member.id
      });
    }
  }
  return out;
}

async function myEventItems(ctx: Ctx, from: number, to: number): Promise<CalItem[]> {
  const rows = await ctx.q<{ id: string; title: string; start_at: Date; end_at: Date; is_private: boolean; kind: string; location: string | null; owner_member_id: string }>(
    "SELECT id, title, start_at, end_at, is_private, kind, location, owner_member_id FROM calendar_events WHERE owner_member_id = $1 AND start_at < $3 AND end_at > $2",
    [ctx.member.id, new Date(from).toISOString(), new Date(to).toISOString()]
  );
  return rows.map((e) => eventItem(e, true));
}

function eventItem(e: { id: string; title: string; start_at: Date | string; end_at: Date | string; is_private: boolean; kind: string; location: string | null; owner_member_id: string }, showTitle: boolean): CalItem {
  const hidden = !showTitle;
  return {
    key: e.id, id: e.id, kind: hidden ? "busy" : "event", title: hidden ? "Bận" : e.title, start_at: new Date(ms(e.start_at)).toISOString(), end_at: new Date(ms(e.end_at)).toISOString(), all_day: false,
    status: null, status_label: null, response: null, response_label: null, color: hidden ? "busy" : e.is_private ? "private" : e.kind, location: hidden ? null : e.location, online: null, href: null,
    is_private: e.is_private, owner_id: e.owner_member_id, occurrence_index: 0, is_host: false
  };
}

interface DueTask { id: string; code: string; title: string; due_at: string; status: string; priority: string; overdue: boolean; href: string }

async function myDueTasks(ctx: Ctx, to: number): Promise<DueTask[]> {
  const now = ctx.now().getTime();
  const rows = await ctx.q<{ id: string; code: string; title: string; due_at: Date; status: string; priority: string }>(
    `SELECT id, code, title, due_at, status, priority FROM tasks WHERE assignee_member_id = $1 AND due_at IS NOT NULL AND status IN ('assigned','accepted','in_progress','blocked','review')
     AND due_at < $2 AND due_at > $3 ORDER BY due_at LIMIT 30`,
    [ctx.member.id, new Date(Math.max(to, now + 7 * 86_400_000)).toISOString(), new Date(now - 30 * 86_400_000).toISOString()]
  );
  return rows.map((t) => ({ id: t.id, code: t.code, title: t.title, due_at: new Date(ms(t.due_at)).toISOString(), status: t.status, priority: t.priority, overdue: ms(t.due_at) < now, href: `/tasks/${t.id}` }));
}

function taskItems(tasks: DueTask[], from: number, to: number): CalItem[] {
  return tasks
    .filter((t) => ms(t.due_at) >= from && ms(t.due_at) < to)
    .map((t) => ({
      key: `task:${t.id}`, id: t.id, kind: "task" as const, title: t.title, start_at: t.due_at, end_at: t.due_at, all_day: true, status: t.status, status_label: null, response: null, response_label: null,
      color: t.overdue ? "overdue" : "task", location: null, online: null, href: t.href, is_private: false, owner_id: null, occurrence_index: 0, is_host: false
    }));
}

/** Thành viên nhóm của người xem: cùng phòng ban (nhân viên đang hoạt động). Khách chỉ thấy lịch của chính mình. */
async function teamMembers(ctx: Ctx): Promise<string[]> {
  if (ctx.isGuest || !ctx.member.department_id) return [ctx.member.id];
  const rows = await ctx.q<{ id: string }>("SELECT id FROM members WHERE department_id = $1 AND status = 'active' AND kind = 'employee' ORDER BY display_name", [ctx.member.department_id]);
  const ids = rows.map((r) => r.id);
  return [ctx.member.id, ...ids.filter((x) => x !== ctx.member.id)];
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/calendar", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("calendar.use");
    const qv = z.object({ view: z.enum(["day", "week", "month"]).optional(), date: zIsoDate.optional(), scope: z.enum(["me", "team", "company"]).optional(), tz: z.string().max(64).optional() }).parse(req.query ?? {});
    const tz = qv.tz && isValidTz(qv.tz) ? qv.tz : viewerTz(ctx);
    if (qv.tz && !isValidTz(qv.tz)) throw new DomainError("VALIDATION_FAILED", "Múi giờ không hợp lệ", { fieldErrors: { tz: "Múi giờ IANA, ví dụ Asia/Ho_Chi_Minh" } });
    const now = ctx.now().getTime();
    const today = localParts(new Date(now), tz).date;
    const view = qv.view ?? "week";
    const date = qv.date ?? today;
    let scope = qv.scope ?? "me";
    if (ctx.isGuest && scope !== "me") scope = "me";
    const r = rangeFor(view, date, tz);
    const tasks = await myDueTasks(ctx, r.to);
    let items: CalItem[] = [];
    let team: { member: MemberLite | null; items: CalItem[] }[] | null = null;
    const mine = [...(await myMeetingItems(ctx, r.from, r.to, { includeCancelled: true })), ...(await myEventItems(ctx, r.from, r.to))];
    if (scope === "me") items = [...mine, ...taskItems(tasks, r.from, r.to)];
    else if (scope === "company") {
      const ev = await ctx.q<{ id: string; title: string; start_at: Date; end_at: Date; is_private: boolean; kind: string; location: string | null; owner_member_id: string }>(
        "SELECT id, title, start_at, end_at, is_private, kind, location, owner_member_id FROM calendar_events WHERE kind = 'company' AND NOT is_private AND start_at < $2 AND end_at > $1",
        [new Date(r.from).toISOString(), new Date(r.to).toISOString()]
      );
      items = [...ev.map((e) => eventItem(e, true)), ...mine.filter((i) => i.kind === "meeting")];
    } else {
      const ids = await teamMembers(ctx);
      const busy = await busyFor(ctx, ids, r.from, r.to, null, { includeEnded: true });
      const myMeetingIds = new Set(mine.filter((i) => i.kind === "meeting").map((i) => i.id));
      const map = await membersLite(ctx, ids);
      team = ids.map((mid) => ({
        member: lite(map, mid),
        items: busy
          .filter((b) => b.member_id === mid)
          .map((b): CalItem => {
            // Tên chỉ hiện khi người xem đọc được: lịch của chính mình, cuộc họp mình cũng được mời, sự kiện không riêng tư.
            const visible = mid === ctx.member.id ? true : b.source === "meeting" ? myMeetingIds.has(b.id) : !b.is_private;
            return {
              key: `${mid}:${b.id}:${b.start}`, id: visible ? b.id : `busy_${mid}_${b.start}`, kind: visible ? (b.source === "meeting" ? "meeting" : "event") : "busy", title: visible ? b.title : "Bận",
              start_at: new Date(b.start).toISOString(), end_at: new Date(b.end).toISOString(), all_day: false, status: null, status_label: null, response: null, response_label: null,
              color: visible ? (b.source === "meeting" ? "meeting" : b.kind) : "busy", location: null, online: null, href: visible && b.source === "meeting" ? `/meetings/${b.id}` : null,
              is_private: b.is_private, owner_id: mid, occurrence_index: 0, is_host: false
            };
          })
      }));
      items = [...mine, ...taskItems(tasks, r.from, r.to)];
    }
    items.sort((a, b) => a.start_at.localeCompare(b.start_at));
    const todayRange = rangeFor("day", today, tz);
    const todayItems = [...(await myMeetingItems(ctx, todayRange.from, todayRange.to, { includeCancelled: false })), ...(await myEventItems(ctx, todayRange.from, todayRange.to))].sort((a, b) => a.start_at.localeCompare(b.start_at));
    return sendOk(
      reply,
      {
        view, scope, date, tz, gmt: gmtLabel(now, tz), label: r.label, prev: r.prev, next: r.next, today, now: new Date(now).toISOString(),
        range: { from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString() },
        days: r.days.map((d) => ({ date: d, label: dmyLocal(d).slice(0, 5), is_today: d === today, in_month: view !== "month" || d.slice(0, 7) === date.slice(0, 7) })),
        items, team, due_tasks: tasks, today_items: todayItems
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" })
    );
  });

  /** Rảnh/bận của nhiều người (chọn giờ họp). Không trả tên lịch của người khác; chỉ khối thời gian "Bận". */
  app.get("/api/v1/calendar/freebusy", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("calendar.use");
    const qv = z.object({ member_ids: z.string().max(4000), from: zIso, to: zIso, exclude_meeting_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const from = Date.parse(qv.from);
    const to = Date.parse(qv.to);
    if (to <= from || to - from > 42 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Khoảng thời gian không hợp lệ (tối đa 6 tuần)");
    let ids = [...new Set(qv.member_ids.split(",").map((s) => s.trim()).filter(Boolean))].slice(0, 60);
    if (ctx.isGuest) ids = ids.filter((x) => x === ctx.member.id);
    const active = ids.length ? (await ctx.q<{ id: string }>("SELECT id FROM members WHERE id = ANY($1) AND status = 'active'", [ids])).map((r) => r.id) : [];
    let exclude: string | null = null;
    if (qv.exclude_meeting_id) {
      const own = await ctx.q("SELECT 1 FROM meeting_attendees WHERE meeting_id = $1 AND member_id = $2", [qv.exclude_meeting_id, ctx.member.id]);
      if (own.length) exclude = qv.exclude_meeting_id;
    }
    const busy = await busyFor(ctx, active, from, to, exclude);
    const map = await membersLite(ctx, active);
    return sendOk(
      reply,
      {
        from: new Date(from).toISOString(), to: new Date(to).toISOString(),
        members: active.map((mid) => ({ member: lite(map, mid), busy: busy.filter((b) => b.member_id === mid).map((b) => ({ start_at: new Date(b.start).toISOString(), end_at: new Date(b.end).toISOString(), label: busyLabel(ctx, b) })) }))
      },
      ctx.meta({ as_of: ctx.nowIso() })
    );
  });

  const zEvent = z.strictObject({
    title: z.string().trim().min(1, "Nhập tên sự kiện").max(200),
    start_at: zIso,
    end_at: zIso,
    timezone: z.string().max(64).optional(),
    is_private: z.boolean().optional(),
    kind: z.enum(["personal", "focus", "leave", "external", "company"]).optional(),
    location: z.string().trim().max(200).nullable().optional()
  });

  app.post("/api/v1/calendar/events", async (req, reply) =>
    withIdempotency(req, reply, "POST /calendar/events", async () => {
      const ctx = req.ctx;
      ctx.require("calendar.use");
      const body = zEvent.parse(req.body ?? {});
      const start = Date.parse(body.start_at);
      const end = Date.parse(body.end_at);
      if (end <= start) throw new DomainError("VALIDATION_FAILED", "Giờ kết thúc phải sau giờ bắt đầu", { fieldErrors: { end_at: "Sau giờ bắt đầu" } });
      if (end - start > 14 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Sự kiện dài tối đa 14 ngày");
      const kind = body.kind ?? "personal";
      if (kind === "company") ctx.require("announcement.manage");
      const tz = body.timezone && isValidTz(body.timezone) ? body.timezone : viewerTz(ctx);
      const id = newId("evt");
      const isPrivate = kind === "company" ? false : Boolean(body.is_private);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO calendar_events (id, tenant_id, owner_member_id, title, start_at, end_at, timezone, is_private, kind, location, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1)", [id, ctx.tenant.id, ctx.member.id, body.title, new Date(start).toISOString(), new Date(end).toISOString(), tz, isPrivate, kind, body.location ?? null, ctx.nowIso()]);
        await ctx.audit(q, { action: "calendar.event_create", object_type: "calendar_event", object_id: id, summary: isPrivate ? "Tạo sự kiện riêng tư" : `Tạo sự kiện ${body.title}` });
      });
      ctx.emit({ to: [ctx.member.id], type: "meeting.updated", data: { calendar_event_id: id } });
      const item = eventItem({ id, title: body.title, start_at: new Date(start), end_at: new Date(end), is_private: isPrivate, kind, location: body.location ?? null, owner_member_id: ctx.member.id }, true);
      return { status: 201, body: { data: item, meta: ctx.meta() } };
    }, { required: true })
  );

  app.delete("/api/v1/calendar/events/:id", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /calendar/events/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const ev = (await ctx.q<{ owner_member_id: string; title: string; is_private: boolean }>("SELECT owner_member_id, title, is_private FROM calendar_events WHERE id = $1", [id]))[0];
      if (!ev || ev.owner_member_id !== ctx.member.id) throw new DomainError("NOT_FOUND");
      await ctx.tx(async (q) => {
        await q.query("DELETE FROM calendar_events WHERE id = $1", [id]);
        await ctx.audit(q, { action: "calendar.event_delete", object_type: "calendar_event", object_id: id, summary: ev.is_private ? "Xoá sự kiện riêng tư" : `Xoá sự kiện ${ev.title}` });
      });
      ctx.emit({ to: [ctx.member.id], type: "meeting.updated", data: { calendar_event_id: id } });
      return { status: 200, body: { data: { id, deleted: true }, meta: ctx.meta() } };
    }, { required: true })
  );
}

