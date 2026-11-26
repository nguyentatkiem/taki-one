/**
 * Tiện ích dùng chung của nhóm G4 (lịch, cuộc họp, phòng họp, biên bản): đọc cuộc họp theo quyền, định dạng giờ theo múi giờ
 * người xem, tính rảnh/bận (không lộ tên lịch riêng tư), dựng thẻ cuộc họp trong chat.
 * Mọi hàm đọc dùng ctx.q: KHÔNG gọi bên trong ctx.tx.
 */
import { DomainError } from "@taki/contracts";
import { addDays, dayOfWeek, localParts, localToUtc, offsetMinutes } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso } from "../../http";
import { lite, membersLite, type MemberLite } from "../../lib/common";
import type { CardAction, CardField, CardView } from "../../lib/cards";

export interface MeetingRow {
  id: string;
  title: string;
  organizer_member_id: string;
  start_at: Date | string;
  end_at: Date | string;
  timezone: string;
  agenda: string[];
  location: string | null;
  online: boolean;
  recurrence: "none" | "daily" | "weekly" | "monthly";
  lobby_enabled: boolean;
  source_conversation_id: string | null;
  room_conversation_id: string | null;
  status: "scheduled" | "live" | "ended" | "cancelled";
  join_token: string | null;
  join_revoked_at: Date | string | null;
  recording_enabled: boolean;
  recording_started_at: Date | string | null;
  recording_stopped_at: Date | string | null;
  recording_by: string | null;
  document_ids: string[];
  file_ids: string[];
  cancelled_reason: string | null;
  started_at: Date | string | null;
  ended_at: Date | string | null;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
}

export interface AttendeeRow {
  meeting_id: string;
  member_id: string;
  response: "pending" | "accepted" | "tentative" | "declined";
  required: boolean;
  responded_at: Date | string | null;
  lobby_at: Date | string | null;
  admitted_at: Date | string | null;
  joined_at: Date | string | null;
  left_at: Date | string | null;
  mic_on: boolean;
  cam_on: boolean;
  audio_only: boolean;
  hand_raised_at: Date | string | null;
  presenting: boolean;
  can_present: boolean;
  recording_notified_at: Date | string | null;
}

export const RESPONSE_LABEL: Record<string, string> = { pending: "Chưa phản hồi", accepted: "Đồng ý", tentative: "Có thể", declined: "Từ chối" };
export const STATUS_LABEL: Record<string, string> = { scheduled: "Sắp diễn ra", live: "Đang diễn ra", ended: "Đã kết thúc", cancelled: "Đã huỷ" };
export const RECURRENCE_LABEL: Record<string, string> = { none: "Không lặp lại", daily: "Hằng ngày", weekly: "Hằng tuần", monthly: "Hằng tháng" };
const WD = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];

export const ms = (v: Date | string | null | undefined): number => (v === null || v === undefined ? NaN : v instanceof Date ? v.getTime() : Date.parse(String(v)));

export function isValidTz(tz: string | null | undefined): tz is string {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** "GMT+7", "GMT+5:30", "GMT-3". */
export function gmtLabel(at: Date | string | number, tz: string): string {
  const off = offsetMinutes(typeof at === "number" ? at : ms(at as any), tz);
  const a = Math.abs(off);
  const h = Math.floor(a / 60);
  const m = a % 60;
  return `GMT${off >= 0 ? "+" : "-"}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

export function hhmm(at: Date | string | number, tz: string): string {
  const p = localParts(typeof at === "number" ? at : new Date(ms(at as any)), tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export function dmyLocal(date: string): string {
  return date.split("-").reverse().join("/");
}

export interface LocalTime { tz: string; gmt: string; date: string; weekday: string; start: string; end: string; end_date: string; text: string; short: string }

/** Giờ của cuộc họp theo múi giờ người xem: "Thứ Năm, 26/11/2026, 14:00 - 15:30 (GMT+7)". */
export function localTime(start: Date | string, end: Date | string, tz: string): LocalTime {
  const s = localParts(new Date(ms(start)), tz);
  const e = localParts(new Date(ms(end)), tz);
  const gmt = gmtLabel(start, tz);
  const st = `${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}`;
  const et = `${String(e.hour).padStart(2, "0")}:${String(e.minute).padStart(2, "0")}`;
  const weekday = WD[dayOfWeek(s.date)];
  const sameDay = s.date === e.date;
  const text = sameDay ? `${weekday}, ${dmyLocal(s.date)}, ${st} - ${et} (${gmt})` : `${weekday}, ${dmyLocal(s.date)} ${st} - ${dmyLocal(e.date)} ${et} (${gmt})`;
  const short = sameDay ? `${dmyLocal(s.date)} ${st} - ${et} (${gmt})` : `${dmyLocal(s.date)} ${st} - ${dmyLocal(e.date)} ${et} (${gmt})`;
  return { tz, gmt, date: s.date, weekday, start: st, end: et, end_date: e.date, text, short };
}

// ---------------------------------------------------------------- Đọc cuộc họp theo quyền

export async function loadMeeting(ctx: Ctx, id: string): Promise<MeetingRow | null> {
  return (await ctx.q<MeetingRow>("SELECT * FROM meetings WHERE id = $1", [id]))[0] ?? null;
}

export async function loadAttendees(ctx: Ctx, id: string): Promise<AttendeeRow[]> {
  return ctx.q<AttendeeRow>("SELECT * FROM meeting_attendees WHERE meeting_id = $1 ORDER BY member_id", [id]);
}

export interface MeetingAccess { m: MeetingRow; attendees: AttendeeRow[]; me: AttendeeRow | null; isHost: boolean }

/** Người tổ chức hoặc người được mời mới đọc được cuộc họp; người khác nhận 404 (không lộ tồn tại). */
export async function requireMeeting(ctx: Ctx, id: string): Promise<MeetingAccess> {
  const m = await loadMeeting(ctx, id);
  if (!m) throw new DomainError("NOT_FOUND");
  const attendees = await loadAttendees(ctx, id);
  const me = attendees.find((a) => a.member_id === ctx.member.id) ?? null;
  const isHost = m.organizer_member_id === ctx.member.id;
  if (!me && !isHost) throw new DomainError("NOT_FOUND");
  return { m, attendees, me, isHost };
}

export function requireHost(a: MeetingAccess, what = "Chỉ người chủ trì được thực hiện thao tác này") {
  if (!a.isHost) throw new DomainError("SCOPE_DENIED", what);
}

export function inRoom(a: AttendeeRow | null | undefined): boolean {
  if (!a || !a.joined_at) return false;
  return !a.left_at || ms(a.left_at) < ms(a.joined_at);
}

export function waitingInLobby(m: MeetingRow, a: AttendeeRow): boolean {
  if (!m.lobby_enabled || a.member_id === m.organizer_member_id || inRoom(a) || a.admitted_at || !a.lobby_at) return false;
  return !a.left_at || ms(a.left_at) < ms(a.lobby_at);
}

/** Cửa sổ tham gia: chưa huỷ/kết thúc, liên kết tham gia chưa bị thu hồi. */
export function joinState(m: MeetingRow, now: number): { open: boolean; reason: string | null } {
  if (m.status === "cancelled" || !m.join_token) return { open: false, reason: "Cuộc họp đã huỷ, liên kết tham gia đã bị thu hồi" };
  if (m.status === "ended") return { open: false, reason: "Cuộc họp đã kết thúc" };
  if (m.status === "scheduled" && now >= ms(m.end_at)) return { open: false, reason: "Đã quá giờ kết thúc cuộc họp" };
  return { open: true, reason: null };
}

/** Phát meeting.updated tới mọi người tham dự (sau khi response thành công). */
export function emitMeeting(ctx: Ctx, m: Pick<MeetingRow, "id">, memberIds: string[], data: Record<string, unknown> = {}) {
  ctx.emit({ to: [...new Set(memberIds)], type: "meeting.updated", data: { id: m.id, meeting_id: m.id, ...data } });
}

// ---------------------------------------------------------------- Lặp lại + rảnh/bận

const RECUR_STEP_DAYS: Record<string, number> = { daily: 1, weekly: 7 };

function addMonthsDate(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Các lần diễn ra của cuộc họp trong khoảng [from, to) (lặp theo giờ địa phương của múi giờ cuộc họp). */
export function occurrences(m: Pick<MeetingRow, "start_at" | "end_at" | "timezone" | "recurrence" | "status">, from: number, to: number, max = 120): { start: number; end: number; index: number }[] {
  const s = ms(m.start_at);
  const e = ms(m.end_at);
  const dur = e - s;
  if (m.recurrence === "none" || !["scheduled", "live"].includes(m.status)) return s < to && e > from ? [{ start: s, end: e, index: 0 }] : [];
  const tz = isValidTz(m.timezone) ? m.timezone : "Asia/Ho_Chi_Minh";
  const p = localParts(new Date(s), tz);
  const time = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
  const out: { start: number; end: number; index: number }[] = [];
  for (let i = 0; i < 800 && out.length < max; i++) {
    const date = m.recurrence === "monthly" ? addMonthsDate(p.date, i) : addDays(p.date, i * (RECUR_STEP_DAYS[m.recurrence] ?? 7));
    const st = i === 0 ? s : localToUtc(date, time, tz);
    if (st >= to) break;
    if (st + dur > from) out.push({ start: st, end: st + dur, index: i });
  }
  return out;
}

export interface BusyItem { member_id: string; source: "meeting" | "event"; id: string; title: string; start: number; end: number; is_private: boolean; kind: string; meeting_status?: string }

/** Khối bận của danh sách thành viên trong [from, to): cuộc họp chưa huỷ (không tính người đã từ chối) + sự kiện cá nhân. */
export async function busyFor(ctx: Ctx, memberIds: string[], from: number, to: number, excludeMeetingId: string | null = null, opts: { includeEnded?: boolean } = {}): Promise<BusyItem[]> {
  if (!memberIds.length) return [];
  const q = (sql: string, p: unknown[]) => ctx.q(sql, p);
  const fromIso = new Date(from).toISOString();
  const toIso = new Date(to).toISOString();
  const mrows = await q(
    `SELECT m.id, m.title, m.start_at, m.end_at, m.timezone, m.recurrence, m.status, a.member_id
     FROM meetings m JOIN meeting_attendees a ON a.meeting_id = m.id
     WHERE a.member_id = ANY($1) AND m.status = ANY($5) AND a.response <> 'declined' AND m.start_at < $3 AND (m.end_at > $2 OR m.recurrence <> 'none') AND ($4::text IS NULL OR m.id <> $4)`,
    [memberIds, fromIso, toIso, excludeMeetingId, opts.includeEnded ? ["scheduled", "live", "ended"] : ["scheduled", "live"]]
  );
  const out: BusyItem[] = [];
  for (const r of mrows as any[]) {
    for (const o of occurrences(r, from, to)) out.push({ member_id: r.member_id, source: "meeting", id: r.id, title: r.title, start: o.start, end: o.end, is_private: false, kind: "meeting", meeting_status: r.status });
  }
  const erows = await q("SELECT id, owner_member_id, title, start_at, end_at, is_private, kind FROM calendar_events WHERE owner_member_id = ANY($1) AND start_at < $3 AND end_at > $2", [memberIds, fromIso, toIso]);
  for (const r of erows as any[]) out.push({ member_id: r.owner_member_id, source: "event", id: r.id, title: r.title, start: ms(r.start_at), end: ms(r.end_at), is_private: r.is_private, kind: r.kind });
  return out.sort((a, b) => a.start - b.start);
}

/** Nhãn khối bận theo người xem: lịch của chính mình hiện tên; của người khác chỉ hiện "Bận" (không lộ tên lịch). */
export function busyLabel(ctx: Ctx, b: BusyItem): string {
  return b.member_id === ctx.member.id ? b.title : "Bận";
}

export interface ConflictView { member: MemberLite | null; busy: { start_at: string; end_at: string; label: string }[] }

export async function findConflicts(ctx: Ctx, memberIds: string[], start: number, end: number, excludeMeetingId: string | null): Promise<ConflictView[]> {
  const busy = (await busyFor(ctx, memberIds, start, end, excludeMeetingId)).filter((b) => b.start < end && b.end > start);
  if (!busy.length) return [];
  const map = await membersLite(ctx, busy.map((b) => b.member_id));
  const by = new Map<string, ConflictView>();
  for (const b of busy) {
    if (!by.has(b.member_id)) by.set(b.member_id, { member: lite(map, b.member_id), busy: [] });
    by.get(b.member_id)!.busy.push({ start_at: new Date(b.start).toISOString(), end_at: new Date(b.end).toISOString(), label: busyLabel(ctx, b) });
  }
  return [...by.values()];
}

// ---------------------------------------------------------------- Thẻ cuộc họp trong chat

export function viewerTz(ctx: Ctx): string {
  return isValidTz(ctx.member.timezone) ? ctx.member.timezone : ctx.tenant.timezone || "Asia/Ho_Chi_Minh";
}

/**
 * Thẻ cuộc họp theo người xem: thời gian theo múi giờ của người xem (kèm nhãn GMT), địa điểm, số người, trạng thái;
 * Tham gia (chỉ khi sắp/đang diễn ra), Đồng ý / Có thể / Từ chối, Xem chương trình. Đã huỷ: không còn nút tham gia.
 * Không có quyền (không phải người tổ chức/tham dự) → null.
 */
export async function meetingCards(ctx: Ctx, ids: string[]): Promise<Map<string, CardView | null>> {
  const out = new Map<string, CardView | null>();
  if (!ids.length) return out;
  const rows = await ctx.q<MeetingRow>("SELECT * FROM meetings WHERE id = ANY($1)", [ids]);
  const att = await ctx.q<AttendeeRow>("SELECT * FROM meeting_attendees WHERE meeting_id = ANY($1)", [ids]);
  const mins = await ctx.q<{ meeting_id: string; status: string }>("SELECT meeting_id, status FROM meeting_minutes WHERE meeting_id = ANY($1)", [ids]);
  const people = await membersLite(ctx, rows.map((r) => r.organizer_member_id));
  const tz = viewerTz(ctx);
  const now = ctx.now().getTime();
  for (const id of ids) {
    const m = rows.find((r) => r.id === id);
    const list = att.filter((a) => a.meeting_id === id);
    const me = list.find((a) => a.member_id === ctx.member.id) ?? null;
    if (!m || (!me && m.organizer_member_id !== ctx.member.id)) {
      out.set(id, null);
      continue;
    }
    out.set(id, buildCard(m, list, me, ctx.member.id, tz, now, lite(people, m.organizer_member_id), mins.find((x) => x.meeting_id === id)?.status ?? null));
  }
  return out;
}

export function buildCard(m: MeetingRow, list: AttendeeRow[], me: AttendeeRow | null, viewerId: string, tz: string, now: number, organizer: MemberLite | null, minutesStatus: string | null): CardView {
  const isHost = m.organizer_member_id === viewerId;
  const lt = localTime(m.start_at, m.end_at, tz);
  const accepted = list.filter((a) => a.response === "accepted").length;
  const live = m.status === "live" || (m.status === "scheduled" && now >= ms(m.start_at) && now < ms(m.end_at));
  const statusLabel = m.status === "scheduled" ? (live ? "Đang diễn ra" : "Sắp diễn ra") : STATUS_LABEL[m.status];
  const tone: CardView["status_tone"] = m.status === "cancelled" ? "danger" : m.status === "ended" ? "neutral" : live ? "warning" : "info";
  const fields: CardField[] = [
    { label: "Thời gian", value: lt.text, icon: "calendar" },
    { label: "Địa điểm", value: m.location ?? (m.online ? "Phòng họp trực tuyến TAKI" : "Chưa xác định"), icon: "map" },
    { label: "Người tham dự", value: `${list.length} người · ${accepted} đồng ý`, icon: "users" }
  ];
  if (me && !isHost) fields.push({ label: "Phản hồi của bạn", value: RESPONSE_LABEL[me.response], tone: me.response === "declined" ? "danger" : me.response === "accepted" ? "success" : me.response === "tentative" ? "warning" : "muted", icon: "check" });
  const actions: CardAction[] = [];
  const js = joinState(m, now);
  if (js.open) actions.push({ key: "join", label: "Tham gia", tone: "primary", method: "POST", endpoint: `/api/v1/meetings/${m.id}/join`, href: `/meetings/${m.id}/lobby` });
  if (me && !isHost && m.status === "scheduled") {
    for (const [key, label, tone2] of [["accepted", "Đồng ý", "success"], ["tentative", "Có thể", "secondary"], ["declined", "Từ chối", "danger"]] as const) {
      actions.push({ key: `respond_${key}`, label, tone: tone2, method: "POST", endpoint: `/api/v1/meetings/${m.id}/respond`, body: { response: key }, disabled_reason: me.response === key ? `Bạn đã chọn "${label}"` : null });
    }
  }
  actions.push({ key: "agenda", label: "Xem chương trình", tone: "secondary", method: "POST", endpoint: `/api/v1/meetings/${m.id}`, href: `/meetings/${m.id}` });
  if (m.status === "ended" && minutesStatus) actions.push({ key: "minutes", label: "Xem biên bản", tone: "secondary", method: "POST", endpoint: `/api/v1/meetings/${m.id}/minutes`, href: `/meetings/${m.id}/minutes` });
  let notice: string | null = null;
  if (m.status === "cancelled") notice = `Cuộc họp đã huỷ${m.cancelled_reason ? `: ${m.cancelled_reason}` : ""}. Liên kết tham gia đã bị thu hồi.`;
  else if (m.recording_enabled) notice = "Cuộc họp đang được ghi hình. Bạn sẽ được thông báo trước khi vào phòng.";
  else if (m.lobby_enabled && js.open) notice = "Có sảnh chờ: người chủ trì cho bạn vào phòng.";
  return {
    type: "meeting",
    object_id: m.id,
    version: Number(m.version),
    code: null,
    title: m.title,
    subtitle: isHost ? "Bạn là người chủ trì" : null,
    status: m.status,
    status_label: statusLabel,
    status_tone: tone,
    owner: organizer,
    fields,
    progress: null,
    options: null,
    notice,
    actions,
    link: `/meetings/${m.id}`
  };
}

// ---------------------------------------------------------------- Lịch: khoảng thời gian

/** Thứ Hai đầu tuần của một ngày. */
export function weekStart(date: string): string {
  return addDays(date, -((dayOfWeek(date) + 6) % 7));
}

/** Số tuần ISO 8601. */
export function isoWeek(date: string): number {
  const d = new Date(`${date}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const fday = (firstThu.getUTCDay() + 6) % 7;
  firstThu.setUTCDate(firstThu.getUTCDate() - fday + 3);
  return 1 + Math.round((d.getTime() - firstThu.getTime()) / (7 * 86_400_000));
}

export function rangeFor(view: "day" | "week" | "month", date: string, tz: string): { days: string[]; from: number; to: number; label: string; prev: string; next: string } {
  let first: string;
  let count: number;
  let label: string;
  let prev: string;
  let next: string;
  if (view === "day") {
    first = date;
    count = 1;
    label = `${WD[dayOfWeek(date)]}, ${dmyLocal(date)}`;
    prev = addDays(date, -1);
    next = addDays(date, 1);
  } else if (view === "week") {
    first = weekStart(date);
    count = 7;
    const last = addDays(first, 6);
    const [, fm, fd] = first.split("-");
    label = fm === last.slice(5, 7) ? `${fd} - ${dmyLocal(last)} (Tuần ${isoWeek(first)})` : `${fd}/${fm} - ${dmyLocal(last)} (Tuần ${isoWeek(first)})`;
    prev = addDays(first, -7);
    next = addDays(first, 7);
  } else {
    const monthFirst = `${date.slice(0, 7)}-01`;
    const monthNext = addMonthsDate(monthFirst, 1);
    first = weekStart(monthFirst);
    const lastDay = addDays(monthNext, -1);
    const lastGrid = addDays(weekStart(lastDay), 6);
    count = Math.round((Date.parse(`${lastGrid}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000) + 1;
    label = `Tháng ${Number(date.slice(5, 7))}/${date.slice(0, 4)}`;
    prev = addMonthsDate(monthFirst, -1);
    next = monthNext;
  }
  const days = Array.from({ length: count }, (_, i) => addDays(first, i));
  return { days, from: localToUtc(days[0], "00:00", tz), to: localToUtc(addDays(days[days.length - 1], 1), "00:00", tz), label, prev, next };
}

export { iso };
