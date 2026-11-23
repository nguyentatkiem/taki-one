/**
 * Fixtures nhóm G4: lịch làm việc tuần 23-29/11/2026 (tuần 48) của Hoàng Nam và đội Marketing, cuộc họp, sự kiện cá nhân,
 * bản ghi họp, transcript và biên bản nháp AI. Toàn bộ là dữ liệu minh hoạ (xem docs/DEV_GUIDE.md).
 * Lưu ý: cột jsonb (agenda, issues, decisions, action_items) truyền chuỗi JSON để seed không đổi thành mảng Postgres.
 */
import type { Row } from "../util";
import { shortHash, searchText, vn } from "../util";
import { C, DOC, M, MEETING, T } from "../ids";
import { deptMembers } from "../world";

export const extraOrder: string[] = [];

const TZ = "Asia/Ho_Chi_Minh";
const MKT = deptMembers("mkt");

type Resp = "pending" | "accepted" | "tentative" | "declined";

interface MeetingSpec {
  id: string;
  title: string;
  organizer: string;
  date: string;
  start: string;
  end: string;
  attendees: string[];
  agenda: string[];
  location?: string | null;
  online?: boolean;
  lobby?: boolean;
  source?: string | null;
  status?: "scheduled" | "live" | "ended" | "cancelled";
  recurrence?: "none" | "daily" | "weekly" | "monthly";
  responses?: Record<string, Resp>;
  presenters?: string[];
  files?: string[];
  documents?: string[];
  cancelledReason?: string;
  createdAt?: string;
  /** Cuộc họp đã kết thúc: ai đã vào phòng (mặc định: người đồng ý). */
  joined?: string[];
  recorded?: { start: string; stop: string };
}

const SPECS: MeetingSpec[] = [
  {
    id: "mtg_g4_mkt_weekly", title: "Họp Marketing đầu tuần", organizer: M("nam"), date: "2026-11-23", start: "09:00", end: "10:00", attendees: MKT,
    agenda: ["Kết quả tuần 47", "Ưu tiên tuần 48", "Vướng mắc cần hỗ trợ"], location: "Phòng họp Tầng 4", online: true, lobby: false, source: C.marketing, status: "ended",
    responses: { [M("mailinh")]: "declined", [M("yen")]: "tentative" }, createdAt: vn("2026-11-18", "16:00")
  },
  {
    id: MEETING.tetPlanning, title: "Review kế hoạch chiến dịch Tết 2027", organizer: M("nam"), date: "2026-11-23", start: "14:00", end: "15:30",
    attendees: [M("nam"), M("minhanh"), M("thuha"), M("khanhlinh"), M("quocvu"), M("tuan"), M("hieu"), M("quocanh")],
    agenda: ["Rà soát tiến độ giai đoạn 1", "Phạm vi và ngân sách giai đoạn 2", "Phân công đầu việc và mốc thời gian"], location: "Phòng họp trực tuyến TAKI", online: true, lobby: true,
    source: C.tet, status: "ended", responses: { [M("quocanh")]: "tentative" }, presenters: [M("minhanh")], files: ["fil_g4_tet_review_slides"],
    joined: [M("nam"), M("minhanh"), M("thuha"), M("khanhlinh"), M("quocvu"), M("tuan"), M("hieu")], recorded: { start: "14:00", stop: "15:29" }, createdAt: vn("2026-11-19", "10:00")
  },
  {
    id: "mtg_g4_partner_abc", title: "Làm việc với đối tác ABC", organizer: M("nam"), date: "2026-11-24", start: "10:30", end: "11:30", attendees: [M("nam"), M("khanhlinh"), M("quocanh")],
    agenda: ["Phạm vi hợp tác quảng cáo dịp Tết", "Báo giá và lịch triển khai"], location: "Văn phòng đối tác ABC, Cầu Giấy", online: false, lobby: false, source: null,
    responses: { [M("quocanh")]: "accepted", [M("khanhlinh")]: "accepted" }, createdAt: vn("2026-11-20", "09:00")
  },
  {
    id: MEETING.dailySync, title: "Họp nhanh chốt timeline chiến dịch Tết", organizer: M("nam"), date: "2026-11-24", start: "14:00", end: "14:30",
    attendees: [M("nam"), M("minhanh"), M("thuha"), M("khanhlinh"), M("quocvu"), M("tuan"), M("hieu")],
    agenda: ["Chốt mốc timeline giai đoạn 2", "Người phụ trách từng hạng mục"], location: "Phòng họp trực tuyến TAKI", online: true, lobby: false, source: C.marketing,
    responses: { [M("minhanh")]: "accepted", [M("thuha")]: "accepted", [M("khanhlinh")]: "tentative", [M("quocvu")]: "accepted" }, createdAt: vn("2026-11-24", "08:45")
  },
  {
    id: "mtg_g4_ai_training", title: "Đào tạo nội bộ: AI trong công việc", organizer: M("lananh"), date: "2026-11-24", start: "15:00", end: "16:00",
    attendees: [M("lananh"), M("dt1"), M("dt2"), M("ngoclinh"), M("nam"), M("huy"), M("baongoc"), M("minhanh"), M("thuha")],
    agenda: ["Học phần 2: viết yêu cầu cho trợ lý AI", "Thực hành với tài liệu nội bộ", "Hỏi đáp"], location: "Phòng đào tạo Tầng 5", online: true, lobby: true, source: C.daoTao,
    responses: { [M("nam")]: "accepted", [M("minhanh")]: "accepted", [M("thuha")]: "tentative", [M("huy")]: "accepted", [M("baongoc")]: "accepted" }, createdAt: vn("2026-11-17", "14:00")
  },
  {
    id: "mtg_g4_daily_tet", title: "Daily dự án Tết 2027", organizer: M("minhanh"), date: "2026-11-25", start: "09:00", end: "10:00",
    attendees: [M("minhanh"), M("nam"), M("thuha"), M("khanhlinh"), M("quocvu"), M("tuan")], agenda: ["Việc đã xong hôm qua", "Việc hôm nay", "Vướng mắc"],
    location: "Phòng họp trực tuyến TAKI", online: true, lobby: false, source: C.tet, responses: { [M("nam")]: "accepted", [M("thuha")]: "accepted", [M("quocvu")]: "accepted" }, createdAt: vn("2026-11-20", "17:00")
  },
  {
    id: "mtg_g4_demo_plan", title: "Demo kế hoạch chiến dịch Tết", organizer: M("nam"), date: "2026-11-25", start: "13:30", end: "15:00",
    attendees: [M("nam"), M("minhanh"), M("thuha"), M("quocvu"), M("trung"), M("quocanh"), M("duy")], agenda: ["Trình bày kế hoạch tổng thể", "Góp ý của Ban Giám đốc", "Các bước tiếp theo"],
    location: "Phòng họp lớn Tầng 3", online: true, lobby: true, source: C.tet, responses: { [M("trung")]: "tentative", [M("minhanh")]: "accepted", [M("quocanh")]: "accepted", [M("duy")]: "declined" },
    presenters: [M("minhanh")], createdAt: vn("2026-11-21", "09:30")
  },
  {
    id: "mtg_g4_printing_cancelled", title: "Họp với đơn vị in ấn", organizer: M("nam"), date: "2026-11-25", start: "16:00", end: "16:30", attendees: [M("nam"), M("quocvu")],
    agenda: ["Mẫu in ấn phẩm Tết"], location: "Phòng họp nhỏ Tầng 4", online: false, lobby: false, source: null, status: "cancelled", cancelledReason: "Đơn vị in ấn dời lịch sang tuần sau",
    responses: { [M("quocvu")]: "accepted" }, createdAt: vn("2026-11-19", "15:00")
  },
  {
    id: "mtg_g4_sync_mkt", title: "Sync team Marketing", organizer: M("minhanh"), date: "2026-11-26", start: "10:00", end: "11:00",
    attendees: [M("minhanh"), M("nam"), M("thuha"), M("quynh"), M("phuongthao"), M("yen"), M("duclong")], agenda: ["Lịch nội dung tuần 49", "Phân bổ bài đăng theo kênh"],
    location: "Phòng họp trực tuyến TAKI", online: true, lobby: false, source: C.marketing, responses: { [M("nam")]: "accepted", [M("thuha")]: "accepted", [M("quynh")]: "accepted", [M("yen")]: "accepted" },
    createdAt: vn("2026-11-20", "11:00")
  },
  {
    id: MEETING.tetKickoff, title: "Triển khai chiến dịch Tết 2027 - Marketing", organizer: M("nam"), date: "2026-11-26", start: "14:00", end: "15:30",
    attendees: [...MKT, M("quocanh"), M("duy"), M("baongoc"), M("trung")],
    agenda: ["Cập nhật tiến độ các hạng mục chiến dịch Tết 2027", "Thảo luận kế hoạch truyền thông giai đoạn 2", "Phân công đầu việc và mốc thời gian"],
    location: "Phòng họp trực tuyến TAKI", online: true, lobby: true, source: C.marketing,
    responses: {
      [M("minhanh")]: "accepted", [M("thuha")]: "accepted", [M("khanhlinh")]: "accepted", [M("quocvu")]: "tentative", [M("mailinh")]: "declined", [M("duclong")]: "accepted",
      [M("quynh")]: "accepted", [M("tuan")]: "accepted", [M("hieu")]: "tentative", [M("quocanh")]: "accepted", [M("baongoc")]: "accepted", [M("trung")]: "tentative"
    },
    presenters: [M("minhanh")], files: ["fil_g4_brief_tet"], documents: [DOC.tetPlan], createdAt: vn("2026-11-23", "16:10")
  },
  {
    id: "mtg_g4_one_on_one", title: "1:1 Minh Anh - Hoàng Nam", organizer: M("nam"), date: "2026-11-26", start: "16:00", end: "17:00", attendees: [M("nam"), M("minhanh")],
    agenda: ["Tiến độ đề cương ABS", "Kế hoạch phát triển quý I"], location: "Phòng họp nhỏ Tầng 4", online: false, lobby: false, source: null, responses: { [M("minhanh")]: "accepted" },
    createdAt: vn("2026-11-16", "09:00")
  },
  {
    id: "mtg_g4_week_review", title: "Tổng kết tuần 48", organizer: M("nam"), date: "2026-11-27", start: "09:00", end: "10:00", attendees: MKT,
    agenda: ["Kết quả theo mục tiêu tuần", "Bài học và điều chỉnh"], location: "Phòng họp Tầng 4", online: true, lobby: false, source: C.marketing,
    responses: { [M("minhanh")]: "accepted", [M("thuha")]: "accepted", [M("quocvu")]: "accepted", [M("tuan")]: "tentative" }, createdAt: vn("2026-11-18", "16:05")
  },
  {
    id: "mtg_g4_december_plan", title: "Họp kế hoạch tháng 12", organizer: M("nam"), date: "2026-12-01", start: "09:00", end: "10:30", attendees: [...MKT, M("trung")],
    agenda: ["Mục tiêu tháng 12", "Ngân sách và nguồn lực", "Lịch chiến dịch cuối năm"], location: "Phòng họp lớn Tầng 3", online: true, lobby: true, source: C.marketing,
    responses: { [M("trung")]: "accepted", [M("minhanh")]: "accepted" }, createdAt: vn("2026-11-23", "17:00")
  }
];

interface EventSpec { id: string; owner: string; title: string; date: string; start: string; end: string; kind: "personal" | "focus" | "leave" | "external" | "company"; private?: boolean; location?: string }

/** Sự kiện cá nhân. Lịch riêng tư (is_private) chỉ hiện "Bận" với người khác (thử rảnh/bận). */
const EVENTS: EventSpec[] = [
  { id: "evt_g4_nam_report", owner: M("nam"), title: "Chuẩn bị báo cáo tháng 11", date: "2026-11-27", start: "13:00", end: "15:00", kind: "focus" },
  { id: "evt_g4_nam_health", owner: M("nam"), title: "Khám sức khoẻ định kỳ", date: "2026-11-25", start: "16:30", end: "17:30", kind: "personal", private: true, location: "Bệnh viện Đa khoa Hà Đông" },
  { id: "evt_g4_nam_family", owner: M("nam"), title: "Đưa con đi học thêm", date: "2026-11-24", start: "17:00", end: "17:45", kind: "personal", private: true },
  { id: "evt_g4_minhanh_pickup", owner: M("minhanh"), title: "Đón con ở trường", date: "2026-11-26", start: "17:00", end: "17:45", kind: "personal", private: true },
  { id: "evt_g4_quocvu_private", owner: M("quocvu"), title: "Lịch cá nhân: làm thủ tục ngân hàng", date: "2026-11-26", start: "14:00", end: "15:00", kind: "personal", private: true },
  { id: "evt_g4_thuha_leave", owner: M("thuha"), title: "Nghỉ phép buổi chiều", date: "2026-11-27", start: "13:30", end: "17:30", kind: "leave" },
  { id: "evt_g4_khanhlinh_tiktok", owner: M("khanhlinh"), title: "Gặp đối tác quảng cáo TikTok", date: "2026-11-26", start: "09:00", end: "10:00", kind: "external", location: "Văn phòng đối tác" },
  { id: "evt_g4_tuan_focus", owner: M("tuan"), title: "Dựng video teaser", date: "2026-11-25", start: "08:30", end: "11:30", kind: "focus" },
  { id: "evt_g4_company_culture", owner: M("baongoc"), title: "Ngày hội văn hoá TAKI", date: "2026-11-28", start: "08:30", end: "11:30", kind: "company", location: "Sảnh Tầng 1" },
  { id: "evt_g4_company_briefing", owner: M("trung"), title: "Giao ban toàn công ty", date: "2026-11-30", start: "08:00", end: "08:30", kind: "company", location: "Trực tuyến" },
  { id: "evt_g4_company_review_deadline", owner: M("ngoclinh"), title: "Hạn chốt đánh giá tháng 11", date: "2026-12-05", start: "08:00", end: "17:30", kind: "company" }
];

/** Transcript cuộc họp đã ghi hình (đã thông báo ghi hình cho mọi người tham dự). Đoạn số 9 chưa xác định người nói. */
const SEGMENTS: { speaker: string | null; at: number; dur: number; text: string }[] = [
  { speaker: M("nam"), at: 12, dur: 40, text: "Chào mọi người, chúng ta bắt đầu rà soát kế hoạch chiến dịch Tết 2027. Mục tiêu hôm nay là rà soát phạm vi giai đoạn 2 và phân công đầu việc." },
  { speaker: M("minhanh"), at: 337, dur: 55, text: "Về tiến độ, các hạng mục giai đoạn 1 gồm brief, ý tưởng chủ đạo và kế hoạch nội dung đã hoàn thành phần lớn. Vấn đề còn lại là thiếu số liệu đối chứng của chiến dịch năm trước." },
  { speaker: M("thuha"), at: 1083, dur: 48, text: "Em đề xuất bổ sung kênh TikTok trong giai đoạn 2 để tăng độ phủ tới nhóm khách hàng trẻ. Dự kiến cần thêm ngân sách cho kênh này." },
  { speaker: M("nam"), at: 1665, dur: 35, text: "Anh đồng ý bổ sung TikTok vào giai đoạn 2. Cả nhóm thống nhất triển khai giai đoạn 2 theo phương án có TikTok." },
  { speaker: M("khanhlinh"), at: 1870, dur: 42, text: "Ngân sách quảng cáo hiện đang chia đều cho Facebook và Google. Rủi ro là chi phí mỗi khách tiềm năng trên TikTok chưa có số liệu." },
  { speaker: M("nam"), at: 2182, dur: 30, text: "Chốt điều chỉnh ngân sách: thêm 50 triệu cho hạng mục TikTok, lấy từ phần dự phòng." },
  { speaker: M("minhanh"), at: 2525, dur: 38, text: "Em sẽ cập nhật kế hoạch chi tiết gồm timeline phân công và KPI trước 28/11." },
  { speaker: M("quocvu"), at: 2910, dur: 25, text: "Em sẽ hoàn thiện bộ key visual phiên bản 2 trước thứ Sáu." },
  { speaker: null, at: 3312, dur: 22, text: "Cần ai đó phụ trách làm việc với đối tác sản xuất TVC về lịch quay." },
  { speaker: M("hieu"), at: 3760, dur: 34, text: "Tôi sẽ tổng hợp số liệu chiến dịch Tết năm trước để làm mốc so sánh, gửi team trước thứ Tư." },
  { speaker: M("tuan"), at: 4500, dur: 30, text: "Lịch dựng video teaser đang chậm vì chưa có kịch bản cuối." },
  { speaker: M("nam"), at: 5330, dur: 28, text: "Thống nhất họp triển khai chính thức vào chiều thứ Năm 26/11. Cảm ơn mọi người." }
];

export function tables(_world: Record<string, Row[]>): Record<string, Row[]> {
  const meetings: Row[] = [];
  const meeting_attendees: Row[] = [];
  const recording_consents: Row[] = [];
  const meeting_recordings: Row[] = [];
  const transcript_segments: Row[] = [];
  const meeting_minutes: Row[] = [];
  const calendar_events: Row[] = [];
  const files: Row[] = [];

  for (const s of SPECS) {
    const start = vn(s.date, s.start);
    const end = vn(s.date, s.end);
    const status = s.status ?? "scheduled";
    const created = s.createdAt ?? vn("2026-11-20", "09:00");
    const recStart = s.recorded ? vn(s.date, s.recorded.start) : null;
    const recStop = s.recorded ? new Date(Date.parse(vn(s.date, s.recorded.stop)) + 46_000).toISOString() : null;
    meetings.push({
      id: s.id, tenant_id: T, title: s.title, organizer_member_id: s.organizer, start_at: start, end_at: end, timezone: TZ, agenda: JSON.stringify(s.agenda),
      location: s.location ?? null, online: s.online ?? true, recurrence: s.recurrence ?? "none", lobby_enabled: s.lobby ?? true, source_conversation_id: s.source ?? null,
      room_conversation_id: null, status,
      join_token: status === "cancelled" ? null : shortHash(`join:${s.id}`, 24),
      join_revoked_at: status === "cancelled" ? vn("2026-11-23", "18:20") : null,
      recording_enabled: false, recording_started_at: recStart, recording_stopped_at: recStop, recording_by: s.recorded ? s.organizer : null,
      document_ids: s.documents ?? [], file_ids: s.files ?? [], cancelled_reason: s.cancelledReason ?? null,
      started_at: status === "ended" ? start : null, ended_at: status === "ended" ? new Date(Date.parse(end) + 60_000).toISOString() : null,
      created_by: s.organizer, created_at: created, updated_at: status === "cancelled" ? vn("2026-11-23", "18:20") : created, version: status === "cancelled" ? 2 : status === "ended" ? 2 : 1
    });
    const members = [...new Set([s.organizer, ...s.attendees])];
    for (const mid of members) {
      const host = mid === s.organizer;
      const response: Resp = host ? "accepted" : s.responses?.[mid] ?? "pending";
      const joined = status === "ended" && (s.joined ? s.joined.includes(mid) : response === "accepted");
      meeting_attendees.push({
        tenant_id: T, meeting_id: s.id, member_id: mid, response, required: true,
        responded_at: response === "pending" ? null : new Date(Date.parse(created) + 3_600_000).toISOString(),
        lobby_at: joined && s.lobby ? new Date(Date.parse(start) - 60_000).toISOString() : null,
        admitted_at: joined && s.lobby && !host ? start : null,
        joined_at: joined ? start : null, left_at: joined ? new Date(Date.parse(end) + 60_000).toISOString() : null,
        mic_on: false, cam_on: false, audio_only: false, hand_raised_at: null, presenting: false,
        can_present: host || (s.presenters ?? []).includes(mid),
        recording_notified_at: joined && recStart ? recStart : null
      });
      if (joined && recStart) {
        recording_consents.push({ id: `rc_g4_${s.id.replace(/^mtg_/, "")}_${mid.replace(/^mem_/, "")}`, tenant_id: T, meeting_id: s.id, member_id: mid, event: "notified", at: recStart });
      }
    }
    if (s.recorded && recStart && recStop) {
      meeting_recordings.push({
        id: `rec_g4_${s.id.replace(/^mtg_/, "")}`, tenant_id: T, meeting_id: s.id, started_at: recStart, ended_at: recStop,
        duration_seconds: Math.round((Date.parse(recStop) - Date.parse(recStart)) / 1000), access: "attendees", retention_until: "2027-05-23", has_transcript: true, created_at: recStart
      });
    }
  }

  // Transcript + biên bản nháp AI của cuộc họp đã kết thúc (M24)
  SEGMENTS.forEach((g, i) => {
    transcript_segments.push({
      id: `ts_g4_tet_planning_${String(i + 1).padStart(2, "0")}`, tenant_id: T, meeting_id: MEETING.tetPlanning, seq: i + 1, speaker_member_id: g.speaker,
      speaker_label: g.speaker ? null : "Người nói chưa xác định", start_ms: g.at * 1000, end_ms: (g.at + g.dur) * 1000, text: g.text
    });
  });
  const ref = (i: number) => [{ start_ms: SEGMENTS[i].at * 1000, end_ms: (SEGMENTS[i].at + SEGMENTS[i].dur) * 1000 }];
  meeting_minutes.push({
    id: "min_g4_tet_planning", tenant_id: T, meeting_id: MEETING.tetPlanning, status: "draft",
    issues: JSON.stringify([
      { text: "Về tiến độ, các hạng mục giai đoạn 1 gồm brief, ý tưởng chủ đạo và kế hoạch nội dung đã hoàn thành phần lớn.", refs: ref(1) },
      { text: "Ngân sách quảng cáo hiện đang chia đều cho Facebook và Google.", refs: ref(4) },
      { text: "Lịch dựng video teaser đang chậm vì chưa có kịch bản cuối.", refs: ref(10) }
    ]),
    decisions: JSON.stringify([
      { text: "Anh đồng ý bổ sung TikTok vào giai đoạn 2.", refs: ref(3) },
      { text: "Chốt điều chỉnh ngân sách: thêm 50 triệu cho hạng mục TikTok, lấy từ phần dự phòng.", refs: ref(5) },
      { text: "Thống nhất họp triển khai chính thức vào chiều thứ Năm 26/11.", refs: ref(11) }
    ]),
    action_items: JSON.stringify([
      { id: "ai_item_1", title: "Cập nhật kế hoạch chi tiết gồm timeline phân công và KPI trước 28/11", assignee_member_id: M("minhanh"), assignee_label: "Nguyễn Minh Anh", due_at: vn("2026-11-28", "17:00"), due_reason: "Transcript ghi mốc 28/11 (giờ mặc định 17:00, cần xác nhận)", needs_confirmation: [], refs: ref(6), task_id: null, accepted: false },
      { id: "ai_item_2", title: "Hoàn thiện bộ key visual phiên bản 2 trước thứ Sáu", assignee_member_id: M("quocvu"), assignee_label: "Đặng Quang Vũ", due_at: vn("2026-11-27", "17:00"), due_reason: "Transcript ghi \"thứ sáu\" → 27/11/2026", needs_confirmation: [], refs: ref(7), task_id: null, accepted: false },
      { id: "ai_item_3", title: "Làm việc với đối tác sản xuất TVC về lịch quay", assignee_member_id: null, assignee_label: "Cần xác nhận", due_at: null, due_reason: null, needs_confirmation: ["Người thực hiện", "Hạn hoàn thành", "Người nói"], refs: ref(8), task_id: null, accepted: false },
      { id: "ai_item_4", title: "Tổng hợp số liệu chiến dịch Tết năm trước để làm mốc so sánh", assignee_member_id: M("hieu"), assignee_label: "Trịnh Văn Hiếu", due_at: vn("2026-11-25", "17:00"), due_reason: "Transcript ghi \"thứ tư\" → 25/11/2026", needs_confirmation: [], refs: ref(9), task_id: null, accepted: false }
    ]),
    notes: null, generated_by: "agent:meeting", generated_at: vn("2026-11-23", "15:42"), edited_by: null, edited_at: null, approved_by: null, approved_at: null, published_at: null, version: 1
  });

  for (const e of EVENTS) {
    calendar_events.push({
      id: e.id, tenant_id: T, owner_member_id: e.owner, title: e.title, start_at: vn(e.date, e.start), end_at: vn(e.date, e.end), timezone: TZ, is_private: Boolean(e.private),
      kind: e.kind, location: e.location ?? null, created_at: vn("2026-11-16", "08:00"), version: 1
    });
  }

  // Tài liệu đính kèm cuộc họp (tệp đã kiểm tra an toàn)
  const fileRow = (id: string, name: string, size: number, meetingId: string, owner: string, preview: string, createdAt: string): Row => ({
    id, tenant_id: T, owner_member_id: owner, name, mime: "application/pdf", size_bytes: size, checksum: null, storage_key: null, status: "ready", scan_result: "clean", blocked_reason: null,
    image_quality: null, width: null, height: null, duration_seconds: null, preview_kind: "pdf", preview_text: preview, thumbnail_color: null, context_type: "meeting", context_id: meetingId,
    conversation_id: null, created_at: createdAt, ready_at: createdAt, revoked_at: null, search_text: searchText(name, preview)
  });
  files.push(
    fileRow("fil_g4_brief_tet", "Brief_chien_dich_Tet_2027.pdf", 2_516_582, MEETING.tetKickoff, M("nam"), "Brief chiến dịch Tết 2027: mục tiêu, thông điệp chính, nhóm khách hàng, kênh triển khai và mốc thời gian giai đoạn 2.", vn("2026-11-23", "16:05")),
    fileRow("fil_g4_tet_review_slides", "Review_ke_hoach_Tet_2027.pdf", 1_843_200, MEETING.tetPlanning, M("minhanh"), "Slide rà soát kế hoạch chiến dịch Tết 2027: tiến độ giai đoạn 1, đề xuất giai đoạn 2, ngân sách.", vn("2026-11-23", "11:20"))
  );

  return { meetings, meeting_attendees, calendar_events, recording_consents, meeting_recordings, transcript_segments, meeting_minutes, files };
}
