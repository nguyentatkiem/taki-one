"use client";
/**
 * G4 dùng chung cho giao diện hoạt động, cuộc gọi, hộp thư, chuỗi chăm sóc: kiểu dữ liệu từ API, nháp trên thiết bị
 * (localStorage khoá taki_crm_draft:<...>, nhãn "chưa lưu"), đổi giờ địa phương theo múi giờ IANA, danh sách trùng lịch.
 */
import * as React from "react";
import { CalendarClock, ClipboardList, Mail, MessageSquare, NotebookPen, Phone } from "lucide-react";
import { Notice, StatusBadge, cn, type Tone } from "@taki/design-system";
import { localParts, localToUtc } from "@taki/domain";
import { api } from "@/lib/api";
import type { MemberLite } from "./common";

// ---------------------------------------------------------------- kiểu dữ liệu

export interface Ref { id: string; code?: string; name: string | null; link?: string; status?: string; stage_name?: string | null }
export interface ActivityItem {
  id: string;
  kind: "call" | "meeting" | "email" | "message" | "task" | "note";
  kind_label: string;
  subject: string;
  body: string | null;
  status: "planned" | "done" | "cancelled";
  status_label: string;
  start_at: string | null;
  end_at: string | null;
  due_at: string | null;
  done_at: string | null;
  timezone: string;
  duration_minutes: number | null;
  local: { tz: string; start: { date: string; time: string } | null; end: { date: string; time: string } | null };
  owner: MemberLite | null;
  participants: MemberLite[];
  external_attendees: { name: string; email?: string | null }[];
  customer: Ref | null;
  contact: Ref | null;
  opportunity: Ref | null;
  lead: Ref | null;
  location: string | null;
  reminder_minutes: number | null;
  outcome: string | null;
  outcome_label: string | null;
  connected: boolean;
  attempt_only: boolean;
  outcome_note: string | null;
  next_step: string | null;
  next_step_due_at: string | null;
  event_id: string | null;
  workspace_sync_state: string | null;
  workspace_sync_label: string | null;
  cancel_reason: string | null;
  is_private: boolean;
  recording: { allowed: boolean; has_recording: boolean; transcript_available: boolean };
  transcript: { speaker: string; text: string; at_second?: number }[] | null;
  ai_summary: AiSummary | null;
  overdue: boolean;
  source: string;
  created_by: MemberLite | null;
  created_at: string;
  updated_at: string;
  version: number;
  can_edit: boolean;
  history?: { action: string; summary: string; reason: string | null; actor_name: string | null; before: any; after: any; at: string }[];
}
export interface AiSummary {
  status: "draft" | "confirmed" | "insufficient_data";
  based_on: "transcript" | "notes";
  confidence: string;
  confidence_reason?: string;
  text: string | null;
  final_text?: string;
  bullets: string[];
  sources: { record_type: string; record_id: string; label: string; as_of: string | null; link: string | null }[];
  flags: string[];
  missing: string[];
  run_id: string | null;
  generated_at: string;
  edited_by_user?: boolean;
  confirmed_at: string | null;
  confirmed_by: MemberLite | null;
}
export interface Connector { key: string | null; id: string | null; name: string; status: string; can_send: boolean; delivery_receipts: boolean; read_receipts: boolean; calendar: boolean; last_sync_at: string | null; note: string | null }
export interface Conflict { member_id: string; member_name: string; kind: "busy" | "leave"; activity_id: string | null; subject: string; start_at: string | null; end_at: string | null }
export interface LinkOptions {
  opportunities: { id: string; code: string; name: string; customer_id: string; contact_id: string | null; customer_name: string }[];
  customers: { id: string; code: string; display_name: string; contact_id: string | null }[];
  leads: { id: string; code: string; full_name: string; status: string }[];
  contacts: { id: string; display_name: string; customer_id: string }[];
}

// ---------------------------------------------------------------- tiện ích

export const TZ_OPTIONS = [
  { key: "Asia/Ho_Chi_Minh", label: "Hồ Chí Minh (GMT+7)" },
  { key: "Asia/Bangkok", label: "Bangkok (GMT+7)" },
  { key: "Asia/Singapore", label: "Singapore (GMT+8)" },
  { key: "Asia/Tokyo", label: "Tokyo (GMT+9)" },
  { key: "Australia/Sydney", label: "Sydney" },
  { key: "Europe/London", label: "London" },
  { key: "America/Los_Angeles", label: "Los Angeles" }
];

export function tzLabel(tz: string): string {
  return TZ_OPTIONS.find((t) => t.key === tz)?.label ?? tz;
}

/** ISO → { date: YYYY-MM-DD, time: HH:MM } theo múi giờ. */
export function splitLocal(iso: string | null | undefined, tz: string): { date: string; time: string } {
  if (!iso) return { date: "", time: "" };
  const p = localParts(iso, tz);
  return { date: p.date, time: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}` };
}

/** Ngày + giờ địa phương (theo múi giờ) → ISO UTC; thiếu dữ liệu → null. */
export function joinLocal(date: string, time: string, tz: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  return new Date(localToUtc(date, time, tz)).toISOString();
}

export function addMinutesToTime(time: string, minutes: number): string {
  const [h, m] = time.split(":").map(Number);
  const t = Math.min(23 * 60 + 59, h * 60 + m + minutes);
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export function fmtDayMonth(date: string): string {
  const [, m, d] = date.split("-");
  return `${Number(d)}/${Number(m)}`;
}

const WD_SHORT = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
export function weekdayShort(date: string): string {
  return WD_SHORT[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

export function longDate(date: string): string {
  const WD = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
  const [y, m, d] = date.split("-");
  return `${WD[new Date(`${date}T00:00:00Z`).getUTCDay()]}, ${Number(d)} tháng ${Number(m)} năm ${y}`;
}

/** Điện thoại (<768px) dùng giao diện M37/M38. */
export function useIsMobile(): boolean {
  const [m, setM] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return m;
}

// ---------------------------------------------------------------- nháp trên thiết bị

const PREFIX = "taki_crm_draft:";
export function loadDraft<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
export function saveDraft(key: string, value: unknown) {
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify({ ...(value as object), saved_at: new Date().toISOString() }));
  } catch {
    /* thiết bị chặn lưu: nháp chỉ còn trong phiên */
  }
}
export function clearDraft(key: string) {
  try {
    window.localStorage.removeItem(PREFIX + key);
  } catch {
    /* bỏ qua */
  }
}

export function newClientMsgId(): string {
  const r = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `cm-${r}`;
}

// ---------------------------------------------------------------- hiển thị

export const KIND_ICON: Record<string, React.ComponentType<{ className?: string }>> = { call: Phone, meeting: CalendarClock, email: Mail, message: MessageSquare, task: ClipboardList, note: NotebookPen };

export function KindIcon({ kind, className }: { kind: string; className?: string }) {
  const I = KIND_ICON[kind] ?? ClipboardList;
  return <I className={cn("h-4 w-4", className)} aria-hidden />;
}

export function activityTone(a: Pick<ActivityItem, "status" | "overdue" | "connected" | "kind" | "outcome">): Tone {
  if (a.status === "cancelled") return "neutral";
  if (a.status === "done") return a.kind === "call" && !a.connected ? "warning" : "success";
  return a.overdue ? "danger" : "info";
}

export function ActivityStatus({ a }: { a: ActivityItem }) {
  const label = a.status === "done" ? (a.outcome_label ?? a.status_label) : a.status === "planned" && a.overdue ? "Quá hạn" : a.status_label;
  return <StatusBadge tone={activityTone(a)}>{label}</StatusBadge>;
}

export function ConflictList({ conflicts, tz }: { conflicts: Conflict[]; tz: string }) {
  if (!conflicts.length) return null;
  return (
    <Notice tone="warning" title="Trùng lịch người tham gia">
      <ul className="mt-1 space-y-1 text-sm">
        {conflicts.map((c, i) => (
          <li key={`${c.member_id}-${c.activity_id ?? i}`}>
            <span className="font-semibold">{c.member_name}</span>: {c.kind === "leave" ? c.subject : `${c.subject}${c.start_at ? ` (${splitLocal(c.start_at, tz).time}-${splitLocal(c.end_at, tz).time})` : ""}`}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs">Xác nhận nếu vẫn muốn giữ khung giờ này; hệ thống không gửi lời mời ra ngoài.</p>
    </Notice>
  );
}

/** Gợi ý liên kết (cơ hội, khách, lead, liên hệ) trong phạm vi người dùng đọc được. */
export function useLinkOptions(enabled: boolean): LinkOptions | null {
  const [data, setData] = React.useState<LinkOptions | null>(null);
  React.useEffect(() => {
    if (!enabled || data) return;
    api.get<LinkOptions>("/activities/link-options").then((r) => setData(r.data)).catch(() => setData({ opportunities: [], customers: [], leads: [], contacts: [] }));
  }, [enabled, data]);
  return data;
}

export function OfflineBanner({ online, pendingLabel }: { online: boolean; pendingLabel?: string | null }) {
  if (online && !pendingLabel) return null;
  return (
    <Notice tone={online ? "info" : "warning"} title={online ? "Có nháp chưa lưu trên thiết bị" : "Đang mất kết nối"}>
      {online ? pendingLabel : "Nội dung được giữ nháp trên thiết bị (chưa lưu, chưa gửi). Khi có mạng, bấm lưu/gửi lại để máy chủ kiểm tra quyền và phiên bản trước khi ghi."}
    </Notice>
  );
}
